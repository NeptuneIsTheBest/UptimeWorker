-- Initial release schema. Apply to an empty database.
CREATE TABLE monitor_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
-- This row stores only the display position of monitors whose group_id is NULL.
-- Its empty internal name cannot collide with a valid user-created group name.
INSERT INTO monitor_groups(id, name, sort_order, version, created_at)
VALUES ('__ungrouped__', '', 0, 1, 0);

CREATE TABLE monitors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('http', 'tcp')),
  config_json TEXT NOT NULL,
  timeout_seconds INTEGER NOT NULL CHECK (timeout_seconds BETWEEN 1 AND 30),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  last_checked_at INTEGER,
  last_ok INTEGER,
  last_latency_ms INTEGER,
  last_error_code TEXT,
  -- The newest displayed check can differ from the greatest accepted scheduling slot.
  last_sample_slot INTEGER,
  last_accepted_slot INTEGER,
  -- Position = UTC day number modulo 90. Each value is [day number, total, successful].
  daily_counts TEXT NOT NULL DEFAULT '{}',
  oldest_stats_day INTEGER,
  interval_minutes INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(interval_minutes) = 'integer' AND interval_minutes BETWEEN 1 AND 60),
  group_id TEXT REFERENCES monitor_groups(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(sort_order) = 'integer' AND sort_order >= 0)
);
CREATE INDEX monitors_due ON monitors(enabled, next_check_at, id);
CREATE INDEX monitors_display_order ON monitors(group_id, sort_order, created_at, id);
CREATE INDEX monitors_stats_expiry ON monitors(oldest_stats_day) WHERE oldest_stats_day IS NOT NULL;

CREATE TABLE check_hours (
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  hour_start INTEGER NOT NULL,
  -- Scheduled timestamp -> [version, milliseconds into the hour, ok, latency, HTTP status, error].
  samples TEXT NOT NULL,
  PRIMARY KEY (monitor_id, hour_start)
) WITHOUT ROWID;
CREATE INDEX checks_retention ON check_hours(hour_start);

-- The write interface also exposes individual samples for ad hoc SQL inspection.
CREATE VIEW check_results AS
  SELECT h.monitor_id, s.value ->> 0 AS monitor_version, CAST(s.key AS INTEGER) AS scheduled_at,
    h.hour_start + (s.value ->> 1) AS checked_at, s.value ->> 2 AS ok,
    s.value ->> 3 AS latency_ms, s.value ->> 4 AS http_status, s.value ->> 5 AS error_code
  FROM check_hours h, json_each(h.samples) s;

CREATE VIEW daily_stats AS
  SELECT m.id AS monitor_id, date((s.value ->> 0) * 86400, 'unixepoch') AS day,
    s.value ->> 1 AS total, s.value ->> 2 AS successful
  FROM monitors m, json_each(m.daily_counts) s;

CREATE TABLE scheduler_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lease_owner TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  last_completed_slot INTEGER NOT NULL DEFAULT 0
);
INSERT INTO scheduler_state(id) VALUES (1);

CREATE TABLE global_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  waf_bypass_enabled INTEGER NOT NULL DEFAULT 0 CHECK (waf_bypass_enabled IN (0, 1)),
  waf_bypass_token TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  page_refresh_seconds INTEGER NOT NULL DEFAULT 30
    CHECK (typeof(page_refresh_seconds) = 'integer' AND
      (page_refresh_seconds = 0 OR page_refresh_seconds BETWEEN 5 AND 3600)),
  auto_incident_after_minutes INTEGER NOT NULL DEFAULT 5
    CHECK (typeof(auto_incident_after_minutes) = 'integer' AND auto_incident_after_minutes BETWEEN 0 AND 1440),
  workers_plan TEXT NOT NULL DEFAULT 'free' CHECK (workers_plan IN ('free', 'paid')),
  probe_concurrency INTEGER NOT NULL DEFAULT 4
    CHECK (typeof(probe_concurrency) = 'integer' AND probe_concurrency BETWEEN 1 AND 6),
  max_checks_per_run INTEGER NOT NULL DEFAULT 10
    CHECK (typeof(max_checks_per_run) = 'integer' AND max_checks_per_run BETWEEN 1 AND 500),
  time_budget_seconds INTEGER NOT NULL DEFAULT 50
    CHECK (typeof(time_budget_seconds) = 'integer' AND time_budget_seconds BETWEEN 40 AND 180)
);
INSERT INTO global_settings(id) VALUES (1);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('incident', 'maintenance')),
  source TEXT NOT NULL CHECK (source IN ('manual', 'automatic')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'stopped')),
  starts_at INTEGER,
  ends_at INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  write_token TEXT NOT NULL DEFAULT '',
  auto_monitor_id TEXT REFERENCES monitors(id) ON DELETE SET NULL,
  CHECK ((type = 'incident' AND starts_at IS NULL AND ends_at IS NULL) OR
    (type = 'maintenance' AND starts_at IS NOT NULL AND ends_at > starts_at))
);
CREATE INDEX events_recent ON events(updated_at DESC, id DESC);
CREATE INDEX events_open_recent ON events(updated_at DESC, id DESC) WHERE status = 'open';
CREATE INDEX events_closed_recent ON events(updated_at DESC, id DESC) WHERE status != 'open';
CREATE INDEX events_monitor_status ON events(auto_monitor_id, status);
CREATE UNIQUE INDEX events_one_open_auto ON events(auto_monitor_id)
  WHERE source = 'automatic' AND status = 'open';

CREATE TABLE event_monitors (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  monitor_key TEXT NOT NULL,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE SET NULL,
  monitor_name TEXT NOT NULL,
  PRIMARY KEY (event_id, monitor_key)
);
CREATE INDEX event_monitors_monitor ON event_monitors(monitor_id, event_id);

CREATE TABLE event_updates (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT CHECK (status IN ('open', 'resolved', 'stopped')),
  source TEXT NOT NULL CHECK (source IN ('manual', 'automatic')),
  created_at INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (title IN (
    'Scheduled', 'Updated', 'In Progress', 'Completed',
    'Investigating', 'Identified', 'Monitoring', 'Resolved', 'Stopped'
  ) AND (title != 'Stopped' OR source = 'automatic'))
);
CREATE INDEX event_updates_event ON event_updates(event_id, created_at, id);

CREATE TABLE monitor_outages (
  monitor_id TEXT PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  last_failed_at INTEGER NOT NULL
);

-- Keep completed suppression intervals even if an announcement is deleted. A
-- maintenance window between two probes must still break the failure streak.
CREATE TABLE event_suppressions (
  id TEXT PRIMARY KEY,
  event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX event_suppressions_monitor ON event_suppressions(monitor_id, starts_at, ends_at);
CREATE INDEX event_suppressions_event ON event_suppressions(event_id);
CREATE INDEX event_suppressions_retention ON event_suppressions(ends_at);

CREATE TRIGGER reset_pending_outage AFTER UPDATE OF last_checked_at ON monitors
WHEN NEW.last_checked_at IS NULL AND OLD.last_checked_at IS NOT NULL
BEGIN
  DELETE FROM monitor_outages WHERE monitor_id = NEW.id;
END;

CREATE TRIGGER reset_disabled_auto_events AFTER UPDATE OF auto_incident_after_minutes ON global_settings
WHEN NEW.auto_incident_after_minutes != OLD.auto_incident_after_minutes
  AND (NEW.auto_incident_after_minutes = 0 OR OLD.auto_incident_after_minutes = 0)
BEGIN
  DELETE FROM monitor_outages;
END;

CREATE TRIGGER stop_deleted_monitor_events BEFORE DELETE ON monitors
BEGIN
  UPDATE event_monitors SET monitor_name = OLD.name WHERE monitor_id = OLD.id;
  INSERT INTO event_updates (id, event_id, title, body, status, source, created_at)
    SELECT 'stop-' || id, id, 'Stopped', '节点已删除，已停止跟踪。', 'stopped', 'automatic',
      CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
    FROM events WHERE auto_monitor_id = OLD.id AND status = 'open';
  UPDATE events SET status = 'stopped', version = version + 1,
    ended_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
    updated_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
    WHERE auto_monitor_id = OLD.id AND status = 'open';
END;

-- Only accepting a current sample changes last_sample_slot. Configuration edits,
-- replays and late samples therefore cannot publish events or advance a timer.
CREATE TRIGGER recover_monitor AFTER UPDATE OF last_sample_slot ON monitors
WHEN NEW.last_sample_slot IS NOT OLD.last_sample_slot AND NEW.last_ok = 1
BEGIN
  -- Recovery must follow progress posted while this probe was in flight.
  INSERT INTO event_updates(id, event_id, title, body, status, source, created_at)
    SELECT 'recovery-' || e.id, e.id, 'Resolved', '检测已恢复正常。', 'resolved', 'automatic',
      MAX(CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), e.updated_at + 1,
        COALESCE((SELECT MAX(u.created_at) + 1 FROM event_updates u WHERE u.event_id = e.id), 0))
    FROM events e WHERE e.auto_monitor_id = NEW.id AND e.status = 'open';
  UPDATE events SET status = 'resolved', ended_at = NEW.last_checked_at,
    updated_at = (SELECT created_at FROM event_updates WHERE id = 'recovery-' || events.id),
    version = version + 1 WHERE auto_monitor_id = NEW.id AND status = 'open';
  DELETE FROM monitor_outages WHERE monitor_id = NEW.id;
END;

CREATE TRIGGER track_failed_monitor AFTER UPDATE OF last_sample_slot ON monitors
WHEN NEW.last_sample_slot IS NOT OLD.last_sample_slot AND NEW.last_ok = 0
BEGIN
  DELETE FROM monitor_outages WHERE monitor_id = NEW.id
    AND ((SELECT auto_incident_after_minutes FROM global_settings WHERE id = 1) = 0
      OR NEW.last_checked_at - last_failed_at > NEW.interval_minutes * 120000
      OR EXISTS (SELECT 1 FROM event_suppressions s WHERE s.monitor_id = NEW.id
        AND s.starts_at <= NEW.last_checked_at AND (s.ends_at IS NULL OR s.ends_at > monitor_outages.started_at)));

  INSERT INTO monitor_outages(monitor_id, started_at, last_failed_at)
    SELECT NEW.id, NEW.last_checked_at, NEW.last_checked_at
    WHERE (SELECT auto_incident_after_minutes FROM global_settings WHERE id = 1) > 0
      AND NOT EXISTS (SELECT 1 FROM events WHERE auto_monitor_id = NEW.id AND status = 'open')
      AND NOT EXISTS (SELECT 1 FROM event_suppressions s WHERE s.monitor_id = NEW.id
        AND s.starts_at <= NEW.last_checked_at AND (s.ends_at IS NULL OR s.ends_at > NEW.last_checked_at))
    ON CONFLICT(monitor_id) DO UPDATE SET last_failed_at = NEW.last_checked_at;

  INSERT INTO events(id, title, body, type, source, status, started_at, created_at, updated_at, auto_monitor_id)
    SELECT 'auto-' || NEW.id || '-' || NEW.last_sample_slot, NEW.name || ' 服务异常',
      '检测持续失败，恢复后将自动更新。', 'incident', 'automatic', 'open',
      o.started_at, NEW.last_checked_at, NEW.last_checked_at, NEW.id
    FROM monitor_outages o, global_settings g
    WHERE o.monitor_id = NEW.id AND g.id = 1 AND g.auto_incident_after_minutes > 0
      AND NEW.last_checked_at - o.started_at >= g.auto_incident_after_minutes * 60000
      AND NOT EXISTS (SELECT 1 FROM events WHERE auto_monitor_id = NEW.id AND status = 'open');
  INSERT INTO event_monitors(event_id, monitor_key, monitor_id, monitor_name)
    SELECT id, NEW.id, NEW.id, NEW.name FROM events WHERE id = 'auto-' || NEW.id || '-' || NEW.last_sample_slot;
  DELETE FROM monitor_outages WHERE monitor_id = NEW.id
    AND EXISTS (SELECT 1 FROM events WHERE auto_monitor_id = NEW.id AND status = 'open');
END;

-- On a normal chronological append the existing expiry hint is already early
-- enough. Only initialization and late checks can introduce an earlier date.
CREATE TRIGGER index_stats_expiry AFTER UPDATE OF last_accepted_slot ON monitors
WHEN NEW.oldest_stats_day IS NULL OR NEW.last_sample_slot IS OLD.last_sample_slot
  OR NEW.last_checked_at < NEW.oldest_stats_day * 86400000
BEGIN
  UPDATE monitors SET oldest_stats_day = first_day
    FROM (SELECT MIN(value ->> 0) AS first_day FROM json_each(NEW.daily_counts))
    WHERE id = NEW.id AND oldest_stats_day IS NOT first_day;
END;

-- A retry can finish in another UTC hour. Only an older, distinct scheduled
-- slot needs to look inside this monitor's retained hours for an earlier copy.
CREATE TRIGGER record_check INSTEAD OF INSERT ON check_results
WHEN EXISTS (
  SELECT 1 FROM monitors m
  WHERE m.id = NEW.monitor_id AND m.version = NEW.monitor_version AND m.enabled = 1
    AND CASE
      WHEN m.last_accepted_slot IS NULL OR NEW.scheduled_at > m.last_accepted_slot THEN 1
      WHEN NEW.scheduled_at = m.last_accepted_slot THEN 0
      ELSE NOT EXISTS (SELECT 1 FROM check_hours h WHERE h.monitor_id = m.id
        AND json_type(h.samples, '$."' || CAST(NEW.scheduled_at AS INTEGER) || '"') IS NOT NULL)
    END
)
BEGIN
  -- D1 numeric bindings arrive as REAL. A view has no column affinity.
  SELECT RAISE(ABORT, 'invalid check result')
    WHERE NEW.scheduled_at IS NOT CAST(NEW.scheduled_at AS INTEGER) OR NEW.scheduled_at IS NULL
      OR NEW.checked_at IS NOT CAST(NEW.checked_at AS INTEGER) OR NEW.checked_at IS NULL
      OR NEW.ok IS NULL OR NEW.ok NOT IN (0, 1)
      OR NEW.latency_ms IS NOT CAST(NEW.latency_ms AS INTEGER) OR NEW.latency_ms IS NULL OR NEW.latency_ms < 0;

  INSERT INTO check_hours(monitor_id, hour_start, samples)
    SELECT NEW.monitor_id, NEW.checked_at - offset,
      json_object(printf('%lld', NEW.scheduled_at), json_array(CAST(NEW.monitor_version AS INTEGER),
        offset, CAST(NEW.ok AS INTEGER), CAST(NEW.latency_ms AS INTEGER), CAST(NEW.http_status AS INTEGER), NEW.error_code))
    FROM (SELECT (CAST(NEW.checked_at AS INTEGER) % 3600000 + 3600000) % 3600000 AS offset) WHERE true
    ON CONFLICT(monitor_id, hour_start) DO UPDATE SET samples = json_patch(samples, excluded.samples);

  -- A late check still contributes to its day. A modulo collision with a
  -- newer date must never replace that newer date's counters.
  UPDATE monitors SET
    daily_counts = (
      SELECT CASE WHEN (cell ->> 0) > day THEN daily_counts
        ELSE json_set(daily_counts, path, json_array(day,
          1 + CASE WHEN (cell ->> 0) = day THEN cell ->> 1 ELSE 0 END,
          CAST(NEW.ok AS INTEGER) + CASE WHEN (cell ->> 0) = day THEN cell ->> 2 ELSE 0 END))
      END
      FROM (SELECT day, path, json_extract(daily_counts, path) AS cell
        FROM (SELECT day, '$."' || ((day % 90 + 90) % 90) || '"' AS path
          FROM (SELECT CAST(NEW.checked_at AS INTEGER) / 86400000 - (NEW.checked_at % 86400000 < 0) AS day)))
    ),
    last_accepted_slot = MAX(COALESCE(last_accepted_slot, NEW.scheduled_at), NEW.scheduled_at),
    (last_sample_slot, last_checked_at, last_ok, last_latency_ms, last_error_code, next_check_at) = (
      SELECT NEW.scheduled_at, NEW.checked_at, NEW.ok, NEW.latency_ms, NEW.error_code, NEW.scheduled_at + interval_minutes * 60000
      WHERE last_checked_at IS NULL OR last_checked_at <= NEW.checked_at
      UNION ALL SELECT last_sample_slot, last_checked_at, last_ok, last_latency_ms, last_error_code, next_check_at
      WHERE last_checked_at > NEW.checked_at
    )
  WHERE id = NEW.monitor_id;
END;

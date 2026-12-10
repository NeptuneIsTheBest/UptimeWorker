# 开发与维护

[English](../development.md) | [简体中文](development.md)

[返回 README](../../README.zh-CN.md)

## 本地环境

首次安装和启动见 [README 本地运行](../../README.zh-CN.md#本地运行)。以下命令均在仓库根目录执行。

[`.dev.vars.example`](../../.dev.vars.example) 中的 `DEV_ACCESS_BYPASS=true` 仅在 Vite 开发模式下对 localhost / 回环地址生效，生产构建会移除该分支。开发服务器应只供本机访问。

开发模式绕过 Worker 公共响应缓存。本地数据库位于 `.wrangler/state/`；浏览器测试使用独立、可丢弃的 `.wrangler/e2e-state/`，与开发及云端数据隔离。

本地 Cron 不会自动按时运行。在开发服务器运行期间，可以手动触发一轮：

```sh
curl 'http://127.0.0.1:5173/cdn-cgi/local/scheduled?cron=*+*+*+*+*'
```

同一分钟内重复触发或上一轮未结束时会跳过。新增或编辑监控后，等待下一个时间窗，或使用后台的“测试连接”。调度行为见[调度与容量模型](architecture.md#调度与容量模型)。

## 验证命令

```sh
npm run check
npx playwright install chromium
npm run test:e2e
```

`npm run check` 先执行单元 / D1 集成测试，再执行包含类型检查的生产构建，包括 D1、Cron 配置及开发鉴权分支移除检查。浏览器测试单独运行；GitHub Actions 并行执行两组检查，全部通过后才部署。

按需单独运行：

| 命令                                                        | 用途                         |
| ----------------------------------------------------------- | ---------------------------- |
| `npm run typecheck`                                         | TypeScript 类型检查          |
| `npm test`                                                  | 单元与 D1 集成测试           |
| `npm run test:watch`                                        | 监听模式运行 Vitest          |
| `npm run test:performance`                                  | 聚合耗时与 D1 行用量验证     |
| `npm run build`                                             | 生产构建及产物检查           |
| `npm test -- tests/platform/api.test.ts`                    | 只验证 API 边界              |
| `npm run test:e2e -- tests/e2e/monitors/management.spec.ts` | 独立运行一个浏览器测试文件   |
| `npm run format`                                            | 使用 Prettier 格式化整个仓库 |

局部格式化使用 `npx prettier --write <文件路径>`，仅检查时改用 `--check`。

使用本机 Chromium 时，将 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 设为可执行文件路径。

### 性能基准

运行 `npm run test:performance -- --reporter=verbose --silent=false` 可打印 D1 行计数。10、100、500 个节点均有完整 90 天历史时，首页监控与统计查询分别读取 30、300、1,500 行，原结构分别为 930、9,300、46,500 行。测试逐字段对照参考响应，并使用含 1 万条事件的数据验证事件筛选。

| 本地 D1 操作           | 读取行数 | 写入行数 |
| ---------------------- | -------: | -------: |
| 新节点首次检测         |       10 |        6 |
| 同小时常规成功检测     |        5 |        3 |
| 重复提交最近时隙       |        1 |        0 |
| 后续小时首次成功检测   |        5 |        4 |
| 连续故障的首次失败     |       10 |        5 |
| 触发事件发布的失败检测 |       17 |       14 |
| 触发事件结束的恢复检测 |       12 |       10 |
| 清理两个过期明细小时行 |        8 |        2 |

测试直接向 `check_results` 提交样本，并单独测量明细清理语句。调度器在保存样本前还会复核租约，在申请和完成时各写一次租约行，整轮用量见 `scheduled_run`。[运行观测](#运行观测)

七天测试在空库内为一个节点写入 10,080 条分钟样本。原结构占用 2,116 KiB，小时结构占用 932 KiB。两者返回完全相同的 1,441 条详情样本，D1 计量的明细读取分别为 1,442 行和 25 行。

两种结构都在首次调用 D1 的 `prepare()` 前开始计时，在读取明细的 `batch()` 返回结果时结束。耗时包含读取监控、计数和明细所需的语句准备、参数绑定和本地 D1 往返。本机每种结构各运行七次，原结构的耗时中位数为 10.21 毫秒，小时结构为 4.61 毫秒。耗时随运行环境变化。

复测对照时，将提交 `f4ab336` 中的原版 `0001_initial.sql` 放入独立目录，把 `UPTIME_BENCHMARK_BASELINE_DIR` 指向该目录，再运行上述性能命令。两种结构各使用独立的空 Miniflare 数据库。

## 测试职责与隔离

| 测试                                                                                | 主要职责                               |
| ----------------------------------------------------------------------------------- | -------------------------------------- |
| [monitors](../../tests/features/monitors/)                                          | 配置、HTTP/TCP 探测、WAF、调度与统计   |
| [groups](../../tests/features/groups/) / [ordering](../../tests/features/ordering/) | 分组归属、原子排序、冲突与检测状态保留 |
| [events](../../tests/features/events/)                                              | 事件生命周期、阶段、静默、恢复与事务   |
| [settings](../../tests/features/settings/)                                          | 设置校验、密钥与并发保存               |
| [status](../../tests/features/status/)                                              | 总状态、维护时间边界与数据错误         |
| [platform](../../tests/platform/)                                                   | API 契约、鉴权、缓存、迁移与部署       |
| [performance](../../tests/performance/)                                             | 聚合结果一致性、耗时与 D1 行预算       |
| [浏览器测试](../../tests/e2e/)                                                      | 页面交互、刷新、表单、排序与响应式布局 |

单元测试使用 HTTP / socket 替身，JWT 使用本地 RSA 密钥；D1 集成测试在本地 workerd 中运行迁移、SQL 和触发器。D1 和浏览器测试需要监听回环端口。

使用 [API 测试客户端](../../tests/support/api-client.ts) 统一身份、请求头和 JSON 请求，将断言放入对应功能测试。浏览器测试聚焦交互，刷新和时间行为使用可控时钟验证。

[浏览器夹具](../../tests/e2e/support/fixtures.ts) 在每个用例前重置数据与设置。各文件须可独立运行。同一工作目录中的测试共用数据库，保持 `workers: 1` 和 `fullyParallel: false` 串行执行，不要在该目录中并行启动多个浏览器测试进程。GitHub Actions 将测试文件分配到四个独立 runner，各自使用独立的服务和数据库。失败截图和 trace 保存到 `test-results/`，由 Actions 以 `browser-test-results-<分片编号>` 上传并保留七天。一个分片失败不会取消其他分片。

本地复现单个分片时，运行 `npm run test:e2e -- --shard=1/4 --reporter=list`，将 `1` 替换为对应分片编号。本地须逐个运行分片，避免共用端口和数据库状态。

## 代码组织

代码按 `web / worker / shared` 分层，各层内按监控、分组、事件、设置和状态展示归档。功能职责、依赖方向、请求与检测流程、样式组织及新增功能约定见[架构与代码组织](architecture.md)。

## 部署配置

手动 [Verify and deploy 工作流](../../.github/workflows/deploy.yml) 仅从 `main` 部署，其他分支运行验证。生产部署使用同一个并发组，已开始的发布运行至结束；排队规则见 [GitHub 并发](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)。

1. `verify` 任务执行 `npm run check`，同时运行四个 `e2e` 任务。每个浏览器任务通过 `npx playwright install --with-deps --only-shell chromium` 安装 Chromium 无头浏览器及系统依赖，再通过 `npm run test:e2e -- --shard=N/4 --reporter=list` 执行对应编号的分片。所有任务使用 npm 缓存并通过 `npm ci` 安装依赖。`verify` 和全部浏览器分片成功后才进入部署。
2. `npm run deploy:prepare` 校验环境变量，按完整名称查找 D1，不存在时创建，存在时复用。并发创建冲突后再次查找；同名结果不唯一或身份无效时停止准备。
3. 脚本读取 `wrangler.jsonc`，将 Worker 名称、D1 绑定、Access 配置、站点名和域名开关写入 `wrangler.deploy.json`，不写入 API Token。
4. 工作流通过 `UPTIME_WRANGLER_CONFIG=wrangler.deploy.json` 重新构建，执行 `npm run deploy:migrate` 应用远端迁移，然后发布 Worker 和静态资源。失败步骤会停止后续步骤。

GitHub Variables 中的 Access 设置优先于 Secrets。Worker 和 D1 名称以小写字母开头，只含小写字母、数字及连字符，最长 63 字符。默认数据库名 `<WORKER_NAME>-db` 使 `WORKER_NAME` 最长为 60 字符；显式设置 `D1_DATABASE_NAME` 时，两者均可为 63 字符。准备脚本按名称复用数据库，因此每个实例使用独立名称。

`WORKERS_DEV` 去除首尾空白并统一大小写后接受 `true` 或 `false`，默认 true，每次部署均应用。预览 URL 关闭，自定义域名绑定保留。直接使用基础 `wrangler.jsonc` 部署时按该文件配置执行，其中 `workers_dev` 为 true。用户配置步骤和默认值见[部署指南](deployment.md)。

## 数据库迁移

`0001_initial.sql` 是面向全新数据库的首次发布基线，直接创建完整的监控、分组、事件、设置与调度结构，包括索引和触发器。它初始化全局设置、调度租约行，以及排序值为 `0` 的内部 `__ungrouped__` 记录；未分组节点仍使用 `group_id = NULL`。

明细存放在以 `(monitor_id, hour_start)` 为主键的 `WITHOUT ROWID` 表 `check_hours`，小时索引用于分批回收。通过 `check_results` 视图可以录入样本和逐条查看明细，通过 `daily_stats` 视图可以查看每个节点的日计数。公开接口直接读取小时行和监控行。

首次发布前，结构变更直接修改此基线。通过 `npm run db:migrate` 初始化全新本地数据库，验证初始化时使用独立持久化目录。部署工作流通过生产 D1 绑定应用同一份 SQL。

迁移测试从空 D1 数据库初始化，检查默认值、约束、索引和外键，并验证检测汇总与级联删除。功能测试覆盖自动事件生命周期与展示排序。测试夹具按编号执行全部 SQL 迁移。

## 运行观测

结合 Worker Cron 日志、CPU 指标与 D1 Row Metrics 查看运行情况。`scheduled_run` 日志包含 `claimed`、`checked`、`stored`、`rowsRead`、`rowsWritten` 和 `elapsedMs`。`checked` 为完成的探测数，`stored` 为通过版本及租约检查后接受的样本数，数据库计数汇总 D1 返回的元数据。`elapsedMs` 包含网络和数据库等待，CPU 执行时间使用平台指标。

十个监控每分钟如期检测时，模型得到每日 14,400 次检测；默认一批十个 HTTP 监控预留 40 次 HTTP 子请求。出站探测请求与 Worker 调用分别计数。实际用量还包含公开页及后台访问、索引、触发器、事件变更和清理。调整频率、并发或批量后，将账户总用量与[容量模型](architecture.md#调度与容量模型)对照。

再次部署后，确认准备日志显示 `Reusing D1 database`，监控与历史仍然可用。仅使用自定义域名时，还应确认 Production 和 Preview URL 开关状态、公开访问及后台登录。

## 回滚与数据库恢复

Worker 回滚恢复代码版本，D1 通过 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) 单独恢复数据库状态。

1. 确定要恢复的 Worker 版本及数据库时间点，检查代码所需结构，以及恢复到该时间点会丢失的后续写入。
2. 在 Cloudflare 回退 Worker 版本；需要恢复数据库时，通过 D1 Time Travel 选择并恢复对应时间点。
3. 恢复后验证 Access 登录、监控配置、定时检测和公开状态。

发布失败时，已完成的数据库迁移仍然生效。选择恢复点前，检查相关 SQL 及目标 Worker 使用的数据库结构。

## 界面语言

界面使用 React Context 和 `src/web/i18n/messages.ts` 中的类型安全词典。新增文案同时补充中英文，动态值使用命名参数，英文复数使用 `one` / `other`。持久通知保存为 `message(key, params)`，错误通过 `errorMessage` 归一化，在渲染时按当前语言解析。

共享校验与 Worker 错误使用稳定错误码和参数。自动事件正文按阶段翻译，标题使用发布时保存的节点名称；手动内容原样展示。API 字段和阶段取值与语言无关，详见[事件生命周期](architecture.md#事件生命周期)。

浏览器测试默认为 `zh-CN`，覆盖范围见[语言测试](../../tests/e2e/platform/i18n.spec.ts)。新增标签、提示、错误、标题和无障碍名称需检查两种语言。

## 文档维护

默认英文文档使用 `README.md` 和 `docs/*.md`，简体中文使用 `README.zh-CN.md` 和 `docs/zh-CN/` 下的同名文件。两版同步更新，保持章节、示例和技术参数一致。

README 概述功能和启动方式，指南围绕完成操作。界面提示说明输入、直接影响和下一步操作。字段约束、重定向及错误码写入 API 参考；调度、公式和事件边界写入架构文档；部署实现、诊断和恢复流程写在本文。描述当前首次发布契约，移除历史升级叙述。

语言切换链接指向同一文档的对应语言版本，其他交叉引用保持当前语言；中文指南通过 `../../` 引用仓库文件。翻译说明和界面名称，保持命令、API 字段、枚举、错误码、配置值及许可证不变。

检查相对链接、锚点、JSON 示例和 Markdown 展示，再执行：

```sh
npx prettier --check README.md README.zh-CN.md "docs/**/*.md"
```

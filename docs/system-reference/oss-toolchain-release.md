---
title: OSS 开发者工具链正式发布专项
type: system-reference
status: active
created: 2026-12-29
---

# OSS 开发者工具链正式发布专项

目标是让外部开发者在没有源码工作区、预装 Skill、维护者 HOME 和私有服务的机器上取得固定版本，用授权的测试租户完成采购开发、集成、升级、恢复和交付。承接[独立开发专项](oss-agent-delivery.md)，原专项留下的 10 项仍按原表管理。范围不含生产部署。

## 本轮交接

- 2026-12-29 UTC，[@auraboot/cli 2.0.0](https://www.npmjs.com/package/@auraboot/cli/v/2.0.0) 首次人工暂存并经 npm 人工审批，latest 回读为 2.0.0。[候选](https://github.com/AuraBootTeam/auraboot/actions/runs/52422122073)与[公开复验](https://github.com/AuraBootTeam/auraboot/actions/runs/52423755389)基于 b57e79403b19f0dbbe7c0ce2f546c0dfc875cb1f。公开 tarball 与候选 SHA-512 一致，独立安装比对 318 个文件。
- 公共 CLI 配套同版源码平台通过采购全流程、两租户隔离、存量授权增撤、迁移恢复、浏览器回读和连续两轮定标演练。R06 的双公开制品复验仍待 R04、R05。历史演练结果按当时制品解释。
- 当前推荐安装 [@auraboot/cli 2.0.2](https://www.npmjs.com/package/@auraboot/cli/v/2.0.2)，包含更新后的[七个 Skills](../../plugins/cli/skills)。旧项目按[升级指引](agent/README.md#upgrade-from-200-or-201)备份、更新和检查本地副本。详见 [R10 集成记录](#r10-集成记录)。四个 SDK 包按接入需求独立发布，均不阻塞 Agent + DSL 开发。

## 发布任务与顺序

| 编号 | 交付与通过条件 | 进度 |
| --- | --- | --- |
| R01 P0 | 冻结 CLI 2.0.0，核对锁文件、MCP 版本、7 个 Skills、Schema、模板、许可与发行说明 | 本地通过 |
| R02 P0 | CLI 单测、空 HOME 安装确切 tarball、三种客户端目录检查、npm 发布演练、摘要清单 | 本地通过 |
| R03 P0 | CLI 2.0.0 首包登记、人工审批、匿名回读 | 已完成，2.0.0 已批准并匿名回读 |
| R10 P0 | 与 R03 同批上线五包统一 OIDC 暂存、人工审批、公开回读 | CLI 2.0.2 已完成 OIDC 暂存、人工审批、匿名回读与采购复验。四个 SDK 仅完成 prepare |
| R04 P0 | 固定平台源码，按现有流程构建 Linux amd64 原生包、镜像、源码包及校验文件，核实全量采购依赖 | 已核对基线，待平台构建冻结 |
| R05 P0 | 候选安装、安全扫描、升级复验、版本兼容表，获授权后发布 RC 与镜像并匿名回读 | 等 R04 |
| R06 P0 | 公开 CLI 和公开平台同批复验，采购、跨租户、存量授权、回滚、浏览器、交付包重放 | 公开 CLI 配套源码验收通过，双公开制品待 R05 |
| R07 P1 | Open Platform SDK 0.2.0 类型检查、单测、独立安装、发布及公开集成 | 本地包通过，未发版 |
| R08 P1 | dsl-types 0.0.2 → nav-model 0.0.1 → plugin-sdk 0.0.1 逐包验证、发布、消费 | 本地包通过，按代码扩展需求延期，未发版 |
| R09 P1 | 仓库入口、CLI、SDK 文档与实际渠道一致，公开验收后再切换官网 | 仓库已整理，官网待公开验收 |

R03 与 R10 共同作为 P0 放行条件。单次本地首发不能代替 OIDC 实测。公开发包顺序仍按表执行。版本为本轮候选，平台下一 RC 名称由平台发布流程确定。Skills、MCP Server、模板和 Schema 随 CLI 分发，无需另外注册 npm 包。

## 对外可用边界

- 默认走 [npm 安装与离线开发](agent/README.md)，也可[从完整源码构建](../../AGENTS.md)。CLI 离线开发不依赖平台。在线能力需要实例和测试租户。已发布的 [1.1 RC1](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.1.0-rc.1) 早于本轮变更，其基础包不能代表完整采购环境。
- 只把已匿名下载、校验和独立安装通过的版本写入公开快速开始。已发布版本不能覆盖。旧项目先备份同名 Skill 的本地改动，升级 CLI 后重新安装并检查。旧 MCP 配置改用 `aura mcp serve`。

## R03 与 R10 统一的 P0 发布流程

[手动工作流](../../.github/workflows/npm-toolchain.yml)适用于 `@auraboot` 下五个包。GitHub 托管的 Ubuntu runner 使用 Node 24.24.0 和 npm 11.21.3。每次指定一个包短名和准确版本，默认只演练。提交、合并、打标签都不会自动发包。无需在 GitHub 保存 npm Token。

| 操作 | 条件 | 结果 |
| --- | --- | --- |
| prepare | 从 main 手动运行，选包、填写版本 | 在无 OIDC 写权限的任务中测试、打包、检查清单和模拟暂存。保留选中的 candidate.tgz 与组清单 14 天 |
| stage | 同批发布已获授权、包已存在、npm 已配置仅暂存信任 | 重新生成本次候选，核对版本空位和内部依赖。仅独立暂存任务持有 `id-token: write`，重验本次制品 SHA-512、包名及版本，禁止执行安装脚本。提交后等待审批 |
| 人工审批 | npm 维护者已启用 2FA | 在 npm 的 Staged Packages 检查包名、版本、latest、来源和本次 stage 摘要。下载暂存件与本次 Actions 制品逐字节比较，一致后批准，异常时拒绝。批准后即公开 |
| verify | 选同一个包和版本，粘贴获批 stage 任务摘要中的完整 `sha512-…` | 匿名确认 latest、版本摘要、官方 tarball 地址及下载字节。验证失败停止后续包，不能把工作流成功等同于业务验收 |

**首次登记与持续发布**

1. GitHub 的 `npm-staging` 环境只允许名为 main 的分支，禁止其他分支和 tag。身份限定为组织 `AuraBootTeam`、仓库 `auraboot`、文件名 `npm-toolchain.yml` 和环境 `npm-staging`。管理员需定期回读分支限制。新建环境后先恢复限制，再启用 npm 信任。
2. 在 npmjs.com 的每个包 Settings → Trusted publishing 选择 GitHub Actions 并逐项填入上述值。仅保留 `npm stage publish`，不允许直接发布或修改 dist-tag。检查旧的信任关系和其他写入渠道。新信任须在 2 天内完成首次成功发布，超期需重建。临近发版再开通。参见 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。
3. 未注册包没有包级信任配置入口。仅在确认包名可用、拥有创建权限、获准公开占位版本后，由维护者在可信机器登录官方 registry，使用 prepare 的已审候选执行一次 `npm stage publish ./candidate.tgz --access=public --tag=latest --ignore-scripts --registry=https://registry.npmjs.org`。新包会立即公开 `0.0.0-stage` 占位，实际版本仍须在 npm 完成人工审批。首版按同样的 verify 步骤回读。后续版本改用 OIDC，禁止在工作流中回退到交互凭据。参见 [npm 暂存与审批](https://docs.npmjs.com/staged-publishing/)。
4. 首发顺序为 cli → 平台与采购验收 → open-platform-sdk → dsl-types → nav-model → plugin-sdk。每次只暂存一个包。三个插件包共用集成验证，清单中其余两个包只用于本地测试。依赖版本未公开时禁止下游暂存。若审批中断或结果未知，先查询 npm 暂存记录和公开版本，不能直接重跑。
5. 留存运行链接、提交、审批人、npm 暂存 ID、制品与 SHA-512、公开回读和业务回归。审批依据是实际 stage 运行的制品，早期 prepare 不能替代。首次手动暂存则使用实际提交的 prepare 制品。禁止在日志、收据和仓库保存登录令牌、OTP 或 OIDC 凭据。

维护者可从实际暂存记录下载并比对，以下命令在含 Actions 候选文件的目录运行。

```bash
set -eu
: "${STAGE_ID:?set the npm stage ID}"
npm stage view "$STAGE_ID" --registry=https://registry.npmjs.org
review="$(mktemp -d)"
(cd "$review" && npm stage download "$STAGE_ID" --registry=https://registry.npmjs.org)
cmp candidate.tgz "$review"/*.tgz
printf 'sha512-'
openssl dgst -sha512 -binary candidate.tgz | openssl base64 -A
printf '\n'
```


## 可重复执行的候选流程

从干净的固定提交执行，使用 Node 24.24.0、npm 11.21.3、pnpm 9.15.9 和 tar。输出目录放在仓库外。CLI 可单独准备。SDK 使用 pnpm 的发布转换并单独安装工作区依赖。保留每次运行的标准输出、错误、退出码和清单。

```bash
set -eu
out="$(mktemp -d)"
echo "$out"
(cd plugins/cli && npm ci --ignore-scripts --no-audit --no-fund)
node scripts/release/toolchain.mjs prepare cli "$out/cli"
node scripts/release/toolchain.mjs verify cli "$out/cli"
pnpm --filter '@auraboot/plugin-sdk...' --filter '@auraboot/open-platform-sdk' --filter './web-admin' install --frozen-lockfile --ignore-scripts
node scripts/release/toolchain.mjs prepare open "$out/open"
node scripts/release/toolchain.mjs prepare plugin "$out/plugin"
node --test scripts/release/*.test.mjs scripts/ci/release-publishing-policy.test.mjs
```

[发布脚本](../../scripts/release/toolchain.mjs)只执行 dry-run。prepare 要求不存在的输出子目录，成功才生成 manifest.json。每组含提交、包名、版本、字节数和 SHA-512。消费者安装传入的原包。CLI 演练三个目录约定，不启动模型客户端。SDK 演练在独立目录编译与加载，Open Platform 的 HTTP 为固定响应。verify 在原提交复查本地文件，清单应在审批时独立保存，防止清单和文件同时被换掉。

## 发布、验收与异常处理

1. 在 npmjs.org 确认发布人、组织权限、目标版本空位、原 latest、批次授权和本地清单。权限不明、凭据失效或同版本存在时停下。只审批本次暂存的 tgz，批准时禁止从源码重新打包。逐包记录 npm 回执。SDK 和平台单独审批。
2. 统一工作流用 verify 按包回读。仅在本地组清单与实际发布件完全一致、同组均已发布时执行 `node scripts/release/toolchain.mjs public cli "$out/cli"`。对 open、plugin 使用对应组名和目录。匿名核对 latest、版本、下载地址、实际字节数和 SHA-512。任一不符暂停公告。网络错误先查询登记状态，禁止盲重发。
3. 从公共 registry 在新目录按精确版本安装，再运行[采购验收](../../examples/procurement/README.md)的外部 CLI 路径。记录 git SHA、安装包摘要、平台 tag 和镜像 digest、能力检查、用户角色及脱敏结果。复验审批拒绝、升级授权同步、收货 10、退 1、库存 9、付款 18000 分、应付余额零、浏览器和第二租户。公开包回读通过与在线业务通过分列。
4. 平台按[部署入口](../../DEPLOY.md)确认实际支持的安装路径。候选需冻结同批代码，核对版本、许可、校验文件、后端/前端/数据库镜像的 amd64 与 arm64 清单和安装回读。原生基础包与全量业务环境分开验收。源码验证不计为制品验收。
5. 失败时冻结后续包和公告。已发包保留证据，按授权恢复原 dist-tag 或发布修正版。首次发布无旧版本时不能宣称已回滚。平台恢复先核对数据备份与旧镜像兼容性。未验证不可逆迁移时禁止覆盖线上数据。

## R10 集成记录

- [CLI 2.0.2](https://github.com/AuraBootTeam/auraboot/pull/2990) 从 `05461f5b2420187fddf5a3a8ed92132c66c952b5` [暂存](https://github.com/AuraBootTeam/auraboot/actions/runs/53114678150)并经维护者审批。公开 latest、[下载包](https://registry.npmjs.org/@auraboot/cli/-/cli-2.0.2.tgz) 和 [Actions 复验](https://github.com/AuraBootTeam/auraboot/actions/runs/53145938406) 均对应 `sha512-trWnTpb5E/xot1FOyB+yvvfjgeFHU9X8mRj+rFr60UZNEOQIIfsuByFS6CPfXQkeghBErSMCM64DhmmD0ImoTQ==`。已验证独立新装和从 2.0.1 升级。
- [CLI 2.0.1 变更](https://github.com/AuraBootTeam/auraboot/pull/2945)合入 main 后，[发布工作流](https://github.com/AuraBootTeam/auraboot/actions/runs/52434482671)从 `923db891d2440915283c7f8b0c5369efc215d48e` 构建并通过 OIDC 暂存。npm 记录发布方为 GitHub Actions（trusted automation），目标标签为 latest。2026-12-29 02:39:35 UTC 创建暂存记录，维护者人工审批后于 02:47:30 UTC 公开。
- 本地候选、Actions 制品、npm 暂存与[公开下载](https://registry.npmjs.org/@auraboot/cli/-/cli-2.0.1.tgz)逐字节一致，共 318 个文件，273324 字节。完整性值为 `sha512-dM7GyHY2jPE/oUK93NXZzGIF7aritIdpcIBb/N2EyU4Khn0v0ibcssgNRfvxN1pkZ0mLwnpm4gyGtc73nkvP1w==`。
- 从公开 2.0.0 升级到本地候选后，Codex、Claude、Cursor 三种布局各七份 Skill 副本均识别为过期，更新后三组逐文件比对通过。候选包通过双租户采购、存量角色授权增撤、迁移恢复与交付重放。公开 2.0.0 升级到公开 2.0.1 也通过同一组副本检查。
- 匿名回读 latest 为 2.0.1，[GitHub 独立复验](https://github.com/AuraBootTeam/auraboot/actions/runs/52436573833)通过。复验时 main 已推进到 9ea837b83，工作流、验证脚本和 CLI 与发包提交一致。Node 24.24.0、npm 11.21.3 在空 HOME、空缓存、无用户配置的新项目按准确版本安装，锁文件摘要与候选一致。三个客户端共 21 份 Skill 均通过检查。[离线示例](agent/development.md)生成 tickets-1.0.0.json。
- 公开包配套同一提交的源码平台，在保留的两个隔离测试租户中用新命名空间复验。七个角色完成采购、分批收货 6+4、退货 1，库存 9、实付 18000 分、余额 0。每个租户浏览器回读 10 个页面、13 行数据，跨租户均返回 404。存量授权增撤、失效计划拒绝、迁移恢复和交付重放通过。
- 两轮定标套件每轮验证 35 次读取、138 次权限拒绝、19 次状态迁移、2 组并发和 1 次回滚。每轮创建 19 条，直接清理 17 条、级联清理 2 条，剩余 0 条。旧套件写入 0 条，故意错报合计后五个模型记录清单保持一致。该结果不覆盖 R06 所需的公开平台制品。

### 后续版本验收

- 本次发现 npm 版本索引可见后，公开 tarball 短暂返回 404。此时先在同一 registry 重试只读下载，比对审核过的 SHA-512，再从空缓存安装。若摘要不一致立即停止。

- GitHub 已创建 npm-staging 环境，回读仅允许 branch 类型的 main。五个短名都在 Node 24.24.0、npm 11.21.3 下完成本地 prepare 和暂存 dry-run。npm 的模拟输出也会出现 staged 字样，不可据此声称远端存在候选。
- 工作流与候选测试覆盖手动触发、最小权限、固定 Action、包名与版本、缺包、重发、依赖、错误摘要和错误 latest。逐包保留 OIDC 暂存、npm 维护者审批和匿名回读三份证据。暂存仍为 staged 时先核对审批结果。公开版本、latest 和摘要三者一致后再安装及切换指南，禁止因回读延迟重复暂存。

## 首轮验证记录

- CLI 2.0.0 以 Node 25.5.0、npm 11.8.0 演练。98 个文件、900 项测试通过。七个 Skill 在 Codex、Claude、Cursor 三种独立空 HOME 布局下安装、重复安装和检查通过。每种布局检查了 116 条命令帮助以及演练包内的测试模板、采购变更和错误修复。未运行真实外部模型。
- Open Platform SDK 0.2.0 类型检查和 4 项单测通过。首次独立消费因测试响应缺少 ETag 正确失败。补上固定 ETag 后，外部 TypeScript 项目验证了资源与版本值。三个插件相关包以 pnpm 9.15.9 打包，npm 离线安装，示例编译、加载、卸载和升级通过。npm 上的 Open Platform SDK 0.1.0 仍为旧基线。
- 本批非公开检查包括发布策略、镜像契约、保留策略、公开回读反例等 17 项，另有引导和采购环境准入测试 18 项。CLI 许可、NOTICE 和历史许可直接取自仓库，SDK 保留独立 LICENSE。包内漂移检查包含许可和通知文件。
- 平台候选需先进入[既有 Linux 原生包流程](../../scripts/ci/verify-oss-native-candidate.sh)，同时保留[镜像发布审批](../../.github/workflows/build-image.yml)。本批未生成平台制品。上轮源码采购结果不计作 R06。外部消费通过 AURA_CLI_PROJECT 和 AURA_CLI_VERSION 锁定项目，指定目录无包、软链接或版本不一致时停止。
- 公开发布前通过显式 registry 确认身份，避免机器默认镜像造成误判。401 表示当前身份不可用，404 仅表示匿名查询未取得包，不能证明有权限创建包。首发授权仅覆盖 @auraboot/cli@2.0.0 的 latest。2.0.1 单独授权 OIDC 暂存并保留人工审批。未包含 SDK、平台、镜像、官网或生产部署。

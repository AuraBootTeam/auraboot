---
title: OSS 开发者工具链正式发布专项
type: system-reference
status: active
created: 2026-12-29
---

# OSS 开发者工具链正式发布专项

目标是让外部开发者在没有源码工作区、预装 Skill、维护者 HOME 和私有服务的机器上取得固定版本，用授权的测试租户完成采购开发、集成、升级、恢复和交付。承接[独立开发专项](oss-agent-delivery.md)，原专项留下的 10 项仍按原表管理。范围不含生产部署。

## 发布任务与顺序

| 编号 | 交付与通过条件 | 进度 |
| --- | --- | --- |
| R01 P0 | 冻结 CLI 2.0.0，核对锁文件、MCP 版本、7 个 Skills、Schema、模板、许可与发行说明 | 本地通过 |
| R02 P0 | CLI 单测、空 HOME 安装确切 tarball、三种客户端目录检查、npm 发布演练、摘要清单 | 本地通过 |
| R03 P0 | npm 身份、scope、版本空位、批次授权，发布 CLI 后匿名下载验真 | 已获本批 CLI 授权，等待 npm 登录与权限核验 |
| R04 P0 | 固定平台源码，按现有流程构建 Linux amd64 原生包、镜像、源码包及校验文件，核实全量采购依赖 | 已核对基线，待平台构建冻结 |
| R05 P0 | 候选安装、安全扫描、升级复验、版本兼容表，获授权后发布 RC 与镜像并匿名回读 | 等 R04 |
| R06 P0 | 公开 CLI 和公开平台同批复验，采购、跨租户、存量授权、回滚、浏览器、交付包重放 | 等 R03、R05 |
| R07 P1 | Open Platform SDK 0.2.0 类型检查、单测、独立安装、发布及公开集成 | 本地包通过，未发版 |
| R08 P1 | dsl-types 0.0.2 → nav-model 0.0.1 → plugin-sdk 0.0.1 逐包验证、发布、消费 | 本地包通过，未发版 |
| R09 P1 | 仓库入口、CLI、SDK 文档与实际渠道一致，公开验收后再切换官网 | 仓库已整理，官网待公开验收 |
| R10 P1 | 自动生成候选、核验公开包与摘要、留存收据，发布动作与验收分离 | 已实现本地流水线，真实公开回读待发包 |

R03 阻塞时可以并行准备候选及 SDK 的离线验证。公开发包顺序仍按表执行。版本为本轮候选，平台下一 RC 名称由平台发布流程确定。Skills、MCP Server、模板和 Schema 随 CLI 分发，无需另外注册 npm 包。

## 对外可用边界

- 当前可用路径是[从完整源码构建](../../AGENTS.md)。CLI 离线开发不依赖平台。在线能力需要实例和测试租户。已发布的 [1.1 RC1](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.1.0-rc.1) 早于本轮变更，其基础包不能代表完整采购环境。
- 只把已匿名下载、校验和独立安装通过的版本写入公开快速开始。已发布版本不能覆盖。旧项目先备份同名 Skill 的本地改动，升级 CLI 后重新安装并检查。旧 MCP 配置改用 `aura mcp serve`。

## 可重复执行的候选流程

从干净的固定提交执行，使用 Node 22 LTS 或更新版本、npm、pnpm 9.15.9 和 tar。输出目录放在仓库外。CLI 可单独准备。SDK 使用 pnpm 的发布转换并单独安装工作区依赖。保留每次运行的标准输出、错误、退出码和清单。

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
node --test scripts/release/toolchain.test.mjs scripts/ci/release-publishing-policy.test.mjs
```

[发布脚本](../../scripts/release/toolchain.mjs)只执行 dry-run。prepare 要求不存在的输出子目录，成功才生成 manifest.json。每组含提交、包名、版本、字节数和 SHA-512。消费者安装传入的原包。CLI 演练三个目录约定，不启动模型客户端。SDK 演练在独立目录编译与加载，Open Platform 的 HTTP 为固定响应。verify 在原提交复查本地文件，清单应在审批时独立保存，防止清单和文件同时被换掉。

## 发布、验收与异常处理

1. 在 npmjs.org 确认发布人、组织权限、目标版本空位、原 latest、批次授权和本地清单。权限不明、凭据失效或同版本存在时停下。只将已批准的 tgz 交给发布操作，禁止从源码重新打包。逐包记录 npm 回执。SDK 和平台单独审批。
2. 发布后立即执行 `node scripts/release/toolchain.mjs public cli "$out/cli"`。对 open、plugin 使用对应组名和目录。匿名核对 latest、版本、下载地址、实际字节数和 SHA-512。任一不符暂停公告。网络错误先查询登记状态，禁止盲重发。
3. 从公共 registry 在新目录按精确版本安装，再运行[采购验收](../../examples/procurement/README.md)的外部 CLI 路径。记录 git SHA、安装包摘要、平台 tag 和镜像 digest、能力检查、用户角色及脱敏结果。复验审批拒绝、升级授权同步、收货 10、退 1、库存 9、付款 18000 分、应付余额零、浏览器和第二租户。公开包回读通过与在线业务通过分列。
4. 平台按[部署入口](../../DEPLOY.md)确认实际支持的安装路径。候选需冻结同批代码，核对版本、许可、校验文件、后端/前端/数据库镜像的 amd64 与 arm64 清单和安装回读。原生基础包与全量业务环境分开验收。源码验证不计为制品验收。
5. 失败时冻结后续包和公告。已发包保留证据，按授权恢复原 dist-tag 或发布修正版。首次发布无旧版本时不能宣称已回滚。平台恢复先核对数据备份与旧镜像兼容性。未验证不可逆迁移时禁止覆盖线上数据。

## 首轮验证记录

- CLI 2.0.0 以 Node 25.5.0、npm 11.8.0 演练。98 个文件、900 项测试通过。七个 Skill 在 Codex、Claude、Cursor 三种独立空 HOME 布局下安装、重复安装和检查通过。每种布局检查了 116 条命令帮助以及演练包内的测试模板、采购变更和错误修复。未运行真实外部模型。
- Open Platform SDK 0.2.0 类型检查和 4 项单测通过。首次独立消费因测试响应缺少 ETag 正确失败。补上固定 ETag 后，外部 TypeScript 项目验证了资源与版本值。三个插件相关包以 pnpm 9.15.9 打包，npm 离线安装，示例编译、加载、卸载和升级通过。npm 上的 Open Platform SDK 0.1.0 仍为旧基线。
- 本批非公开检查包括发布策略、镜像契约、保留策略、公开回读反例等 17 项，另有引导和采购环境准入测试 18 项。CLI 许可、NOTICE 和历史许可直接取自仓库，SDK 保留独立 LICENSE。包内漂移检查包含许可和通知文件。
- 平台候选需先进入[既有 Linux 原生包流程](../../scripts/ci/verify-oss-native-candidate.sh)，同时保留[镜像发布审批](../../.github/workflows/build-image.yml)。本批未生成平台制品。上轮源码采购结果不计作 R06。外部消费通过 AURA_CLI_PROJECT 和 AURA_CLI_VERSION 锁定项目，指定目录无包、软链接或版本不一致时停止。
- 公开发布前通过显式 registry 确认身份，避免机器默认镜像造成误判。401 表示当前身份不可用，404 仅表示匿名查询未取得包，不能证明有权限创建包。CLI 授权限于本批 @auraboot/cli@2.0.0 的 latest。未包含 SDK、平台、镜像、官网或生产部署。

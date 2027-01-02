<h1 align="center">
  <img src="docs/assets/readme/wordmark.svg" width="340" alt="AuraBoot">
</h1>

<p align="center">
  <a href="https://github.com/AuraBootTeam/auraboot/stargazers"><img src="https://img.shields.io/github/stars/AuraBootTeam/auraboot?style=flat&amp;logo=github&amp;color=1675cd" alt="GitHub Stars"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/Java-21-148149" alt="Java 21"></a>
  <a href="LICENSE.txt"><img src="https://img.shields.io/badge/license-Community_3.0-186abc" alt="Community License 3.0"></a>
  <a href="https://auraboot.com/docs/zh-CN/"><img src="https://img.shields.io/badge/docs-auraboot.com-161b22" alt="开发文档"></a>
  <a href="https://github.com/AuraBootTeam/auraboot/issues"><img src="https://img.shields.io/badge/community-Issues-e56832" alt="问题与反馈"></a>
</p>

<p align="center">
  <a href="https://auraboot.com/zh/#interactive"><img src="docs/assets/readme/zh-CN/demo.svg" width="266" alt="打开交互演示"></a>
  <a href="https://auraboot.com/zh/showcase/"><img src="docs/assets/readme/zh-CN/showcase.svg" width="266" alt="浏览业务场景"></a>
</p>

<p align="center"><a href="README.md">English</a> | <strong>简体中文</strong></p>

**v1.0.0 许可提示**　平台自有部分采用 [Community License 3.0](./LICENSE.txt)，源码可用，非 OSI 开源。Gitee 可能显示历史文件 `LICENSE-LEGACY-2.0.txt` 的 Apache-2.0 标签。[按版本查看许可和商业范围](https://auraboot.com/zh/license/)。

## 面向 AI 时代的企业应用开发平台

**把共性做进平台，把差异留给业务。** 定义好数据模型，就能生成列表、表单和详情页。开发者可以直接改，也可以让 AI 按工程规范改。客户有自己的核验方式？加一条业务命令，或把整套工作台做成插件。

[本地安装](#快速开始) · [开发文档](https://auraboot.com/docs/zh-CN/)

![产品全景 · 看板、甘特排期与报价驾驶舱](docs/assets/readme/zh-CN/board-1.webp)

## 用 AuraBoot 能做什么

一支项目团队可以在同一套应用里安排工作、审批变更、核对交付成本。换成客户跟进、服务工单或设备巡检，仍然可以复用下面这套能力。

| 团队需要什么 | 平台怎么支持 |
| --- | --- |
| 快速做出能用的第一版 | 模型、字段和关联关系决定默认页面，需要时再用设计器微调布局。 |
| 不同岗位看同一批数据 | 在表格、看板、日历、甘特图等视图间切换。 |
| 说得清一项决定的依据 | 规则决定走哪条路径，流程把任务交给责任人，SLA 约定处理时限。 |
| 一次操作有据可查 | 业务命令检查权限并执行操作，自动化可以监听事件，触发后续动作。 |
| 多租户协作 | 按租户、组织和角色划分访问范围，用审计日志跟踪操作。 |
| 下一次交付能复用 | 将页面、命令、组件打包为插件，客户专属逻辑单独扩展。 |

## 从一张报价单看交付进度与成本

华辰制造的交付预算为 **12.8 万元**，报价 **12 万元**，拆成 **6 项工作**，计划投入 **62 人日**。下面是示例数据在实际应用中的画面。

**下一步谁来办？** 看板上每张卡片都是一项交付工作。切到甘特图，就能判断哪些工作可以并行。

![交付事项按状态分组](docs/assets/readme/zh-CN/kanban.png)

<details>
<summary>展开查看这批事项的排期</summary>

![交付事项甘特图](docs/assets/readme/zh-CN/gantt.png)

</details>

**钱花在哪里？** 打开报价单，逐项核对投入、单价和金额。切到驾驶舱，就能按交付类别比较成本。

![交付报价单与明细](docs/assets/readme/zh-CN/quote.png)

<details>
<summary>展开查看完整报价驾驶舱</summary>

![总额、分类占比和事项明细](docs/assets/readme/zh-CN/dashboard.png)

</details>

<details>
<summary>只看应用搭建 · 2 项工作，4.8 万元，24 人日</summary>

![应用搭建筛选后的指标与明细](docs/assets/readme/zh-CN/filtered.png)

</details>

[报价与分析](https://auraboot.com/zh/showcase/complex-quotation/) · [审批与分流](https://auraboot.com/zh/showcase/rules-approval/) · [时限与催办](https://auraboot.com/zh/showcase/sla/)

[模型与页面](https://auraboot.com/zh/showcase/model-pages/) · [联动图表](https://auraboot.com/zh/showcase/component-dashboards/) · [图文报告](https://auraboot.com/zh/showcase/component-reports/) · [自动化](https://auraboot.com/zh/showcase/automation/)

## 技术架构

**模型**定义数据，**页面**组织信息，**命令**执行业务动作，**权限**限定谁能操作。涉及多人协作时，由**流程**串联办理步骤。**插件**把这些定义和自有代码一起交付。

![技术架构示意 · 模型、页面、命令与运行治理](docs/assets/readme/zh-CN/board-2.webp)

以交付验收为例。页面按钮和获得授权的 Agent 可以调用同一条命令。服务端在同一个入口校验权限、执行预算规则、记录处理结果。即使用户绕开页面，权限检查依然生效。

交付示例运行在 Core 上。**实际办理审批任务和触发 SLA 催办需要单独配置 Aura BPM**。只做规则判断不会创建审批任务。CRM 等业务套件也需要独立安装。

Java 21 · Spring Boot · React · PostgreSQL　|　[架构详解](ARCHITECTURE.md) · [性能与追踪](docs/system-reference/oss-web-performance-and-tracing.md)

## AI 如何参与开发和业务办理

**开发应用。** 请 AI 给交付单加一个交付日期，保留原有记录。Skills 提供工程规范，AI 修改 DSL，再用 CLI 校验并列出变更计划。检查后再导入，重开一张老单据，核对金额和状态。

**办理业务。** 请 Agent 起草一条交付任务。核对负责人和日期，确认后再回到任务列表检查结果。这条路径需要配置模型、工具和目标数据的访问权限。

![开发者修改 DSL 与业务人员确认任务的两条路径](docs/assets/readme/zh-CN/board-3.webp)

[安装 CLI 和 Skills](docs/system-reference/agent/README.md) · [查看业务草稿](https://auraboot.com/zh/showcase/agent-draft/) · [核对执行结果](https://auraboot.com/zh/showcase/agent-action/)

## 从一个按钮扩展到一套工作台

需要交付核验时，先在页面加一个按钮，绑定核验命令。检查项多了，可以写个组件集中显示。要接入已有系统，可以订阅事件或调用 API。下个项目也用得上这套流程，就把工作台打包成插件。

![扩展示意 · 交付核验按钮、自定义组件与工作台插件](docs/assets/readme/zh-CN/board-4.webp)

按照 [CLI 准备说明](docs/system-reference/agent/README.md) 配好工具后，可在新项目目录**离线**试做一个工单插件。先查看命令结构，创建配置插件。

```bash
aura schema list
aura schema get command --examples
aura --agent-mode plugin init tickets --ide --non-interactive --plugin-id com.acme.tickets \
  --namespace tickets --display-name Tickets --plugin-type config
```

再根据示例模型生成页面和命令。检查通过后，插件包会输出到 `dist/`，此时还没有写入任何业务环境。

```bash
cd tickets
aura dsl scaffold commands tickets_sample
aura dsl scaffold pages tickets_sample
aura --agent-mode plugin validate . --strict
aura --agent-mode dsl diagnose
aura test plan .
aura --agent-mode dsl plan .
aura --agent-mode plugin build .
ls dist
```

[插件开发](docs/system-reference/agent/development.md) · [集成接口](packages/open-platform-sdk/README.md) · [扩展示例](https://auraboot.com/zh/showcase/extensions/)

## 快速开始

**想亲手操作？先选一条路线。** [网页演示](https://auraboot.com/zh/#interactive)用模拟数据，刷新会重置。下面两条路线请分别使用新目录和独立工作区。

- **看项目交付**：按下方两条 Docker 命令启动，选「官方案例」。完成一项里程碑、刷新，再单独更新项目进度并重开看历史。
- **建工单应用**：[跳到创建本地应用](https://auraboot.com/docs/zh-CN/getting-started/installation/)，选空白工作区。导入后重新登录网页，查看工单菜单。

|你的目标|从哪里开始|
|---|---|
|本地体验并保存数据|下方两条 Docker 命令。选择官方案例或空白工作区，无需安装 Node.js 或全局 Aura CLI。|
|开发业务插件|已有实例可直接使用。[项目内安装 CLI 和 Skills](docs/system-reference/agent/README.md)，用 `pnpm exec aura` 运行本地工具。|
|修改平台源码|按下方源码步骤单独构建。首次启动需要下载依赖并编译，建议预留时间。|
|验证原生基础包|仅限已取得完整候选包和收据的团队。[验证步骤](distribution/application/native-install.md)不含案例，当前没有公开下载。|

[浏览器交互演示](https://auraboot.com/zh/#interactive) 刷新后会重置。想要保存修改，请在本地安装项目交付示例，无需模型密钥。

在全新空目录中运行。需要 Linux AMD64 容器、支持 `--wait` 的 Docker Compose v2、curl 和空闲的 3000 端口。请使用未占用的目录名作为 Compose 项目名。

```bash
curl -fsSL https://auraboot.com/install/1.0.0-3/compose.cn.yaml -o compose.yaml &&
docker compose up -d --wait
```

打开 [localhost:3000](http://localhost:3000)，设置组织和管理员账号，选择「官方案例」体验项目交付、报价和驾驶舱，或选择空白工作区。再次启动执行 `docker compose up -d --wait`。仅供本机试用，请勿用于升级。

### 创建本地应用

准备 Node.js 22+、npm、支持 Linux AMD64 容器的 Docker 和支持 `--wait` 的 Compose v2。用 Bash 或 Zsh 打开空目录，Windows 可用 WSL2。先在当前目录安装 pnpm，避免 Corepack 自动下载其他版本。确认版本为 `9.15.9` 后再创建项目。

```bash
npm install --prefix .auraboot-tools --ignore-scripts --no-audit --no-fund pnpm@9.15.9
export PATH="$PWD/.auraboot-tools/node_modules/.bin:$PATH"
pnpm --version
pnpm create auraboot my-app
cd my-app
pnpm check
pnpm bundle tickets
pnpm dev
```

打开终端打印的地址，创建管理员，选择空白工作区，名称填写 `Huachen`。继续在原终端操作。登录和导入共用同一地址，若改过端口，请替换 3000。按 CLI 提示输入管理员邮箱和密码。

```bash
export AURA_API_URL=http://127.0.0.1:3000
pnpm exec aura login --tenant Huachen
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --dry-run
```

确认目标地址、工作区和 20 项资源后，在这个全新试用实例执行导入。

```bash
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --yes
```

退出网页并重新登录即可查看工单。遇到 401 时用工作区名称重新登录 CLI。运行 `pnpm stop` 可停止项目并保留数据。

<details>
<summary>从源码构建</summary>

**本地试用正式版。** 准备 Git、支持 `--wait` 的 Docker Compose v2、Python 3.8+、Bash 和 curl。Windows 请用 WSL2。确认 3000 和 15432 端口空闲，在新目录执行一次。首次会编译源码并导入案例，可能覆盖配置，请勿复用已有数据库。

```bash
git clone --depth 1 --branch v1.0.0 https://github.com/AuraBootTeam/auraboot.git auraboot &&
cd auraboot &&
test "$(git rev-parse HEAD)" = "808dbab8230b43b67ed6d95a89fccf72dc0230c4" &&
python3 scripts/prepare-quickstart-env.py --file .env --new-local-evaluation &&
docker compose --profile full up --build -d --wait &&
bash ./scripts/project-delivery-demo.sh
```

打开 [localhost:3000](http://localhost:3000)，用 `admin@auraboot.com` / `Test2026x` 登录并立即修改密码。进入「华辰制造 · 供应链协同平台」，完成一项待办里程碑，刷新后核对完成数从 **2/4 变为 3/4**。以后直接登录即可。

安装成功后，在项目目录运行 `docker compose --profile full up -d` 即可再次启动，无需重新初始化。

</details>

<details>
<summary>备选方式 · 从校验过的发行包安装</summary>

1. 从[正式发行页](https://github.com/AuraBootTeam/auraboot/releases/tag/v1.0.0) 下载 **auraboot-1.0.0-source.tar.gz** 和 **source.sha256** 到空目录。GitHub 自动生成的压缩包缺少资源清单。解压后请保留 `.auraboot-source.json`。
2. 准备 Bash、curl、Python 3.8+ 和 Docker Compose v2，使用空数据卷和空闲端口，勿复用预览版数据库。Windows 请使用 WSL2。遇到错误立即停止。

```bash
(
set -e
if command -v sha256sum >/dev/null; then sha256sum -c source.sha256; else shasum -a 256 -c source.sha256; fi
test ! -e auraboot-1.0.0
tar -xzf auraboot-1.0.0-source.tar.gz
cd auraboot-1.0.0
python3 scripts/prepare-quickstart-env.py --file .env --new-local-evaluation
docker compose --profile full up --build -d
docker compose --profile full ps
)
```

等后端状态变成 healthy，在同一终端执行下面的初始化命令。**仅限全新空实例执行一次**，会覆盖配置，不能用来升级或修复已有环境。

```bash
cd auraboot-1.0.0 && bash scripts/project-delivery-demo.sh
```

</details>

[安装说明](https://auraboot.com/docs/zh-CN/getting-started/installation/) · [项目交付教程](https://auraboot.com/docs/zh-CN/getting-started/project-delivery/) · [不含示例的原生基础包](distribution/application/native-install.md)

## 社区与服务

[反馈问题](https://github.com/AuraBootTeam/auraboot/issues/new/choose) · [参与贡献](CONTRIBUTING.md) · [私下报告安全问题](SECURITY.md) · [咨询企业定制与技术支持](https://auraboot.com/zh/contact/)

## 许可

AuraBoot 采用 [Community License 3.0](LICENSE.txt)，**源码可用，非 OSI 开源许可**。在遵守许可、保留官方标志、名称、品牌主题和归属标识等条件下，可用于商业用途、客户交付和行业 SaaS。禁止使用受限代码经营与平台竞争的通用开发平台。

白标需单独授权。标准版面向指定主体内部使用，商业版覆盖约定范围的客户交付和行业产品。独立 SDK 包、第三方声明和此前已授予的权利沿用各自条款。

[许可范围](LICENSE-SCOPE.md) · [常见问题](LICENSE-FAQ.md) · [第三方声明](NOTICE) · [版本与服务](https://auraboot.com/zh/pricing/)

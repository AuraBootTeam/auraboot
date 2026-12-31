# AuraBoot · 本地试用 / Local trial

适用 Linux AMD64 容器，已验证 Docker Compose 2.40.3。请解压到新目录，在包含
`compose.yaml` 的目录里运行以下命令。需要一个未使用的 Compose 项目名，默认取目录名。
仅供本机试用，请勿复用现有数据库或用于升级。

For Linux AMD64 containers with Docker Compose v2 (tested on 2.40.3).
Extract into a fresh folder with an unused Compose project name. In the directory
containing compose.yaml, run the following command. For local trials only.
Do not use with an existing database or to upgrade a deployment.

```sh
docker load -i images.tar.gz && docker compose up -d --pull never --wait
```

打开 <http://localhost:3000>，选择语言，填写组织、管理员邮箱和独立密码。
可选官方项目交付案例或空白工作区。首次导入完成后，用刚才的账号登录。
如端口被占用，启动前在同目录新建 .env 并写入 `AURABOOT_PORT=18080`，改用该端口。

Open <http://localhost:3000>, choose a language and set your organization,
administrator email and password. Select a blank workspace or the project
delivery example (Chinese records). Sign in after setup. If port 3000 is
busy, put `AURABOOT_PORT=18080` in a new .env file before startup and use that port.

- 校验 / Verify files: `sha256sum -c SHA256SUMS` or `shasum -a 256 -c SHA256SUMS`
- 停止 / Stop: `docker compose stop`
- 再次启动 / Start again: `docker compose up -d --pull never --wait`

若初始化中断，请保留全部数据卷，查看本地日志。不要重复导入。
If setup stops midway, keep all volumes and check `docker compose logs` locally.
Do not retry the import on the same data.

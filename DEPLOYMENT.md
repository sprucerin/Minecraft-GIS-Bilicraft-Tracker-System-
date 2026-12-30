# MGIS 内测部署与维护

适用于 MGIS 网站版 0.9.2，推荐 Ubuntu Server 24.04 LTS、x86-64、本地 SSD 和支持 Compose 规范的 `docker compose` 插件（V2 或 V5）。**默认仅供宿主机和 SSH 隧道访问。不要直接发布管理端，也不要把开发端口开放给访客。** 管理员只有一个共享口令。访客端没有独立账号，能看到全部玩家位置与历史轨迹。先通过受控网络做内测。

## 1. 选对运行方式

| 用途 | 命令 | 默认入口 | 数据目录 |
| --- | --- | --- | --- |
| Windows 单页开发 | `npm run dev` | 127.0.0.1:5173 | `%TEMP%\bilicraft-tracker-dev-5173` |
| Windows 网站双端开发 | `npm run dev:web` | 管理 5174，访客 5175 | `%TEMP%\minecraft-gis-web-dev-5174` |
| 原生正式运行 | `npm run build` 后 `npm start` 或双击 `Start.cmd` | 127.0.0.1:3000，本地全功能 | 项目下 `data` 或 `BILICRAFT_DATA` |
| Linux Docker 生产 | 初装见第 4 节，平时 `sudo docker compose up -d` | 127.0.0.1:3000 访客，127.0.0.1:3001 管理 | 宿主机 `MGIS_DATA_DIR`，示例为 `/srv/mgis/data` |

**Windows PowerShell，在网站工作树根目录**。第一次开发安装 Node.js 24 LTS，然后执行以下命令。已有工作环境不用反复运行 `npm ci`，它会重建依赖目录。

```powershell
npm ci
npm run dev:web
```

单页开发把第二行换成 `npm run dev`。两种开发方式都保留 Vite 热更新、后端自动重启和临时库隔离，忽略 `BILICRAFT_DATA`。网站预览登录方式见[开发说明](docs/web-development.md)。原生发布另开 PowerShell 执行以下命令，**会使用本机正式数据**。

```powershell
npm run build
npm start
```

开发和原生发布都不依赖 Docker。Windows 仍可用 `npm run setup:training` 配置训练环境。想让同一台电脑上的原生正式服务和容器同时运行，给容器换回环端口，且必须使用不同数据目录。浏览器按来源保存缓存，建议始终用不同端口。

### 容器里运行什么

- 一个容器内的 Node.js 24 LTS 进程同时提供两套静态页面、API、采集、备份和 SQLite 服务。只有管理员点击训练时才启动 Python 子进程。两个入口分别注册路由，访客端没有管理接口。应用不运行 Vite、tsx、调试器或另一个数据库服务。
- 构建用 `npm ci` 和 `package-lock.json`。生产镜像使用 Debian trixie slim、内置 `node:sqlite`、Linux Python 3.13 虚拟环境和 `libgomp1`，不会复制 Windows 的依赖、虚拟环境、工作树或数据库。训练版本锁见 `requirements-training-linux.lock`，改动训练依赖后用 `uv pip compile requirements-training.txt --python-version 3.13 --python-platform x86_64-manylinux_2_28 --only-binary :all: --no-header --no-annotate -o requirements-training-linux.lock` 更新，并重做验收。其他 CPU 架构需另验二进制 wheel。
- 起步建议 2 vCPU、4 GiB 内存、40 GiB 可扩容 SSD。百万点查询、大文件导入、多人同时回放或训练建议从 4 vCPU、8 GiB 以上实测。这是规划建议，不是容量保证。磁盘要同时容纳镜像、主库、日志、WAL、学习库、JSON 备份槽位和至少一份恢复副本。大 JSON 的解析内存可能明显高于文件大小。
- 使用独立、支持文件锁的本地 ext4 或 XFS 目录。避免 NFS、SMB、同步盘和多主机同时写入。绑定整个目录，保留 `tracker.sqlite`、可选的 `learning.sqlite`、两者的 `-wal`、`-shm`、`-journal` 以及 `backups/`。监控设置、网址和采集开关在主库里。学习库保存标注、模型和启用状态。
- 服务会在数据目录的 `map-cache/resources.sqlite` 中缓存瓦片、地图配置、地标、铁路和近期采集汇总。请预留约 2 GiB 缓存空间和额外文件系统余量。可用空间不足 1 GiB 时暂停写缓存。此目录无需随玩家数据备份或迁移。需要清理时先停服，只清理 `map-cache/`，会丢失近期监控汇总，下一次看图需要重新下载。不要删除上级数据目录。
- Dynmap 按访问范围缓存，细节、中间层和概览分别保鲜 1、3、7 天，不需要配置定时下载或迁移旧缓存。旧缓存到期后逐步沿用新周期。瓦片更新时间与玩家采集频率相互独立。
- 如果站点自行配置了内容安全策略，铁路公开瓦片直连需要在 `connect-src` 中保留 `'self'` 并允许 `https://pub-051657fe55414cbea2688a0d4c5ecd76.r2.dev`。不需要开放全部跨域来源。反向代理示例无需改动。浏览器可以在「地图图层」中关闭直连，网络或跨域失败也会暂时切回代理。服务端的流量和瓦片统计不含用户直连图床的流量。
- 部分统计缓存位于服务内存。IndexedDB 热力快照、浏览偏好、下载的图片和视频在客户端。容器 `/tmp` 使用临时内存盘，重建后不保留。项目默认每 24 小时自动备份一次，有玩家数据才执行，默认轮换 12 个自动槽位。手动和变更前的保护备份不随自动槽位轮换，需监控空间。

## 2. 准备 Ubuntu Server 24.04

除标明 Windows 的片段外，以下命令在 **Linux 服务器的 Bash 终端**执行。使用有 sudo 权限的普通用户。所有 `example.com`、`203.0.113.10`、`192.0.2.10`、`ubuntu`、版本号和带“替换”的内容都要替换为自己的值。默认路径和端口可以直接使用，改过就要同步修改相关命令。不要把密码、域名证书私钥、备份发到聊天或仓库。

下面针对全新服务器，按 [Docker 官方 Ubuntu 安装指南](https://docs.docker.com/engine/install/ubuntu/) 配置 APT。若主机已有其他网站和 Docker，请先检查版本与现有容器，不要直接替换软件包、清理镜像或重启 Docker。

```bash
sudo apt update
sudo apt install -y ca-certificates curl git openssl python3 util-linux nano
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
sudo docker run --rm hello-world
```

确认有 Docker 服务端、Engine 28 或更新版本，以及支持 `docker compose` 和 `up --wait` 的插件。旧版 Engine 的回环发布存在[同一二层网络可访问的例外](https://docs.docker.com/engine/network/port-publishing/)。本文使用系统级 Docker 和 sudo，不要求把用户加入拥有高权限的 docker 组。云安全组先只对自己的管理 IP 开放 SSH，不放行 3000、3001、5173、5174、5175。

## 3. 获取代码和准备配置

**先确认版本标签已经推送到 GitHub**。当前网站版使用 `v0.9.2`。网站版更新统一提交到 `mgis-web`，`main` 保留本地稳定版。服务器按已验证的版本标签检出代码。私有仓库请先配置自己的 GitHub SSH 密钥或凭据管理器，不要把令牌放进仓库地址。

```bash
REPO='https://github.com/sprucerin/Minecraft-GIS-Bilicraft-Tracker-System-.git'
REV='v0.9.2'
git clone --no-checkout "$REPO" "$HOME/mgis"
cd "$HOME/mgis"
git switch --detach "refs/tags/$REV"
git log -1 --oneline
test -f compose.yaml && test -f Dockerfile && test -f DEPLOYMENT.md
```

以下 Linux 命令均从 `cd "$HOME/mgis"` 开始。命令报错时先排查，不继续执行下一步。**仅首次安装**创建独立目录和密钥。下面的命令遇到已存在的文件或目录会停止；迁移或更新时先确认原有文件用途。密码由随机数生成到独立文件，不进入镜像、Compose 环境变量或命令参数。

```bash
(
  set -eu
  umask 077
  test ! -e .env
  cp .env.example .env
  sudo mkdir -m 0750 /srv/mgis
  sudo install -d -o 10001 -g 10001 -m 0700 /srv/mgis/data
  sudo install -d -o root -g root -m 0700 /srv/mgis/secrets /srv/mgis/archives
  sudo sh -ec 'umask 077; set -C; openssl rand -hex 32 > /srv/mgis/secrets/admin-password'
  sudo chown 10001:10001 /srv/mgis/secrets/admin-password
  sudo chmod 0400 /srv/mgis/secrets/admin-password
)
nano .env
```

| .env 变量 | 示例与用途 |
| --- | --- |
| `COMPOSE_PROJECT_NAME` | `mgis`，决定容器、默认网络和构建镜像的项目名。不要与其他项目重复 |
| `MGIS_DATA_DIR` | `/srv/mgis/data`，宿主机绝对目录。正常启动必须已有有效主库 |
| `MGIS_ADMIN_PASSWORD_FILE` | `/srv/mgis/secrets/admin-password`，只填文件路径。密码为 24–256 个无空格可打印 ASCII 字符 |
| `MGIS_VISITOR_PORT`、`MGIS_ADMIN_PORT` | 宿主机回环端口，默认 3000 和 3001，必须不同且未占用 |
| `MGIS_PUBLIC_ORIGIN`、`MGIS_TRUSTED_PROXY` | 默认都留空。启用反向代理时共同填写，见第 8 节 |

Compose 只传递显式列出的变量。容器内部 `BILICRAFT_DATA=/var/lib/mgis` 对应整目录挂载，`MGIS_BIND=0.0.0.0` 仅作用于容器内部。生产入口 `dist/deploy.cjs` 的内部端口默认 3000 和 3001，可识别 `GIS_WEB_VISITOR_PORT` 和 `GIS_WEB_ADMIN_PORT`，使用本配置只改宿主机映射。密码由 [Compose secret 文件](https://docs.docker.com/compose/how-tos/use-secrets/) 挂载，`GIS_WEB_ADMIN_PASSWORD_FILE` 指向该文件。网站开发环境变量 `GIS_WEB_ADMIN_PASSWORD` 不用于部署。用户名固定为 `admin`。

容器以数字 UID/GID `10001:10001` 运行。核对宿主机上这个 UID 没有被其他不可信服务使用。上述权限适用于默认 rootful Docker，无 user namespace 重映射。若开启 rootless 或映射，请先核对主机 UID。不要用 `chmod 777` 或以 root 跑应用解决权限问题。

## 4. 首次构建与启动

```bash
cd "$HOME/mgis"
sudo docker compose config --quiet
sudo docker compose config
sudo docker compose build --pull mgis
```

核对 `source` 为正确的宿主机数据目录，两个 `host_ip` 均为 `127.0.0.1`。首次构建需要访问官方镜像、Debian、npm 和 PyPI。可先运行隔离验收，见第 11 节。对于 2 GiB 的小内存服务器，先单独运行验收，另开 SSH 窗口用 `free -h`、`df -h /` 检查余量。避免在构建时同时导入大库或训练模型。

**二选一**。已有数据优先走第 7 节的整目录迁移。只有全新安装或准备用网页导入完整 JSON 时才执行下面的空库初始化。

```bash
sudo docker compose run --rm --no-deps mgis init
```

`init` 只接受已存在且完全空的目录。普通启动和 `check` 遇到缺库、空文件、损坏、目录错误或权限不足都会报错。主库符合本项目 0.8.1 的结构才允许启动。**发现丢库不要运行 init**，先查挂载路径与原备份。

新库建好或整目录恢复后，先离线校验再启动。`check` 和 `init` 都不会启动采集。运行中的实例持有目录锁，离线命令此时会失败。

```bash
sudo docker compose run --rm --no-deps mgis check
sudo docker compose up -d --wait --wait-timeout 240
sudo docker compose ps
sudo docker compose exec -T mgis node dist/deploy.cjs --version
curl -fsS http://127.0.0.1:3000/healthz
curl -fsS http://127.0.0.1:3000/api/public/summary
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/api/status
```

应看到 `healthy`、与检出版本一致的 `0.9.2`、`{"ok":true}`、玩家和点数统计，最后一行是未认证管理请求的 `401`。健康检查验证访客进程、主库文件及读取和管理端认证门槛，不依赖外部地图是否在线。`unless-stopped` 可在故障退出和 Docker 重启后自动恢复。手动停止的服务需要手动启动。单纯标为 unhealthy 不会自动重启，应排查原因。

## 5. 从自己的电脑访问

**Windows PowerShell**。把 `ubuntu@203.0.113.10` 换成实际 SSH 用户和服务器地址。若改了服务器回环端口，修改每个 `-L` 最后面的端口。本机用 13000 和 13001，避免与原生服务冲突。

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13000:127.0.0.1:3000 -L 127.0.0.1:13001:127.0.0.1:3001 ubuntu@203.0.113.10
```

保持窗口开启，使用 Chrome 或 Edge 打开 [访客页面](http://127.0.0.1:13000/) 和 [管理页面](http://127.0.0.1:13001/)。按 Ctrl+C 断开隧道，不影响服务器。管理端使用浏览器 HTTP Basic 登录框，用户名 `admin`。**只在 SSH 隧道内使用**，Basic 本身不加密。生产端不签发开发 Cookie，不读取访客 Cookie 来授权。请用支持登录框的浏览器，在专用浏览器配置或无痕窗口内使用，退出时关闭该会话的全部窗口。

**Linux**，仅在可信、没有录屏或终端记录的个人终端读取密码，存入自己的密码管理器。不要复制进工单或聊天。

```bash
sudo cat /srv/mgis/secrets/admin-password
```

采集开关位于管理端的“系统设置”。填入最终的 Dynmap 和铁路服务地址并保存。全新安装默认暂停采集，启用后关闭所有浏览器也会继续运行。已填写铁路服务地址时，后台会在有在线玩家时自动读取列车乘客和位置，记录铁路行程。升级后原实验开关不再生效。服务重启时会从主库读取采集设置。请先停掉旧机器上的同源采集，再在新机启用，目录锁无法约束其他机器或不同数据目录。

## 6. 日常查看与维护

**Linux**。以下各行按需执行。跟踪日志和资源时按 Ctrl+C 可退出查看。

```bash
cd "$HOME/mgis"
sudo docker compose ps -a
sudo docker compose logs --tail=100 mgis
sudo docker compose logs -f --tail=50 mgis
sudo docker stats "$(sudo docker compose ps -q mgis)"
sudo docker inspect --format '{{json .State.Health}}' "$(sudo docker compose ps -aq mgis)"
sudo docker inspect --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' "$(sudo docker compose ps -aq mgis)"
df -h /srv/mgis
sudo du -sh /srv/mgis/data /srv/mgis/archives
```

```bash
sudo docker compose stop mgis
sudo docker compose start mgis
sudo docker compose restart mgis
```

`restart` 不会应用修改后的环境变量。更改 `.env`、密码文件或端口后执行以下命令。

```bash
sudo docker compose config --quiet
sudo docker compose up -d --force-recreate --wait --wait-timeout 240
```

只改代码或 Dockerfile 时，按第 9 节先备份，然后运行 `sudo docker compose build mgis` 和 `sudo docker compose up -d --wait --wait-timeout 240`。重建期间宿主机目录仍然保留。每个容器只保留最多 5 份约 10 MiB 的 Docker 日志。运行监控、采集异常及备份时间可在管理端查看。

`docker compose stop` 发送 SIGTERM，程序停止新采集和自动备份调度，取消训练，等待在途请求和正在写入的备份结束，再关闭 SQLite。容器最多等待 3 分钟，超时可能被强制终止。大库应根据实测增加 `stop_grace_period`。更新和停机前避开上传、训练和大文件导出，确认日志中出现“MGIS 已关闭数据库”。

## 7. 备份、恢复和从 Windows 迁移

### 7.1 选一种方案

- **完整搬迁、更新前快照或版本回滚**，用停机后的整目录归档。它包括所有 SQLite 文件、标注、模型、设置、事件和原备份，保留原始格式。不要在服务写入期间单独复制主文件。SQLite 事务可能仍在 WAL 或日志文件中，参见 [SQLite 文件一致性说明](https://www.sqlite.org/howtocorrupt.html)。
- **在线日常备份**，使用管理端“立即备份到本机”（此处“本机”指运行服务的服务器）或自动备份，应用通过独立只读事务导出第 2 版 JSON，写完才改名。自动文件在 `backups/auto/`，手动和变更前快照在 `backups/`。可以将已完成的 JSON 另存异地，不复制 `.tmp`。自动槽位不会替代异机备份。
- **仅迁移完整业务 JSON**，在旧系统选全部时间、全部玩家、JSON。新机按第 4 节初始化空库后，使用第 5 节的管理端导入。只支持第 2 版且上传上限为 512 MiB。导入会替换现有轨迹库并暂停采集。全量 JSON 携带有内容的学习库，筛选文件无法用于完整迁移。旧备份可能不包含地图配置或学习数据。JSON 不迁移原来的备份目录。超限或需要逐文件保留时改用整目录归档。

保护备份超过 512 MiB 时，服务会拒绝清空、导入替换和下调历史点数上限，保留原记录。请按下文停机并验证整目录归档，在新目录演练恢复。验证归档不会解除网页端的大小限制。日常手动和自动备份仍能生成超过此限制的 JSON。

### 7.2 Windows 整目录迁移

先在管理端暂停自动采集，记下玩家数、点数、主要配置和启用的模型。正常停止所选实例并确认它已经退出。若是由 Codex 在后台启动的开发服务，先请 Codex 停止对应的 5174/5175 实例，**只关浏览器无效**。不要用强制结束全部 Node 进程的命令。

**Windows PowerShell**，在要迁移的项目目录中执行。下面默认选用本机网站开发库，正是通过 5174 导入数据的目录。若迁移 0.8.1 正式库，只替换 `$Source` 一行，使用该程序目录里的 `data` 或实际的 `BILICRAFT_DATA`。修改过管理端口时按启动日志选择临时目录。开发库在系统临时目录，请尽早另存一份备份。

```powershell
$Source = Join-Path $env:TEMP 'minecraft-gis-web-dev-5174'
# 原生正式库可改用下面这行，先进入原生版所在目录
# $Source = (Resolve-Path -LiteralPath '.\data').Path
$Remote = 'ubuntu@203.0.113.10'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Archive = Join-Path $HOME "mgis-$Stamp.tar.gz"
if (-not (Test-Path -LiteralPath (Join-Path $Source 'tracker.sqlite') -PathType Leaf)) { throw '没有找到主库' }
if (Test-Path -LiteralPath $Archive) { throw '归档已存在' }
Get-ChildItem -LiteralPath $Source -Force
tar.exe -czf $Archive -C $Source .
if ($LASTEXITCODE -ne 0) { throw '归档失败' }
(Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash | Set-Content -Encoding ascii -LiteralPath "$Archive.sha256"
ssh $Remote "umask 077; mkdir -p ~/mgis-transfer; chmod 700 ~/mgis-transfer"
if ($LASTEXITCODE -ne 0) { throw '创建传输目录失败' }
scp $Archive "$Archive.sha256" ($Remote + ':mgis-transfer/')
if ($LASTEXITCODE -ne 0) { throw '传输失败' }
Write-Output $Archive
```

**Linux**，先完成第 2、3 节和第 4 节的构建，跳过 `init`。将下方文件名换成刚上传的实际名称。`restore` 检查同名 `.sha256`，只将可信备份解压到新建的 `restored-*` 目录，不覆盖旧库。校验值只能检测意外损坏，必须确认来源。

```bash
cd "$HOME/mgis"
ls -lh "$HOME/mgis-transfer"
ARCHIVE="$HOME/mgis-transfer/mgis-替换为实际时间.tar.gz"
sudo bash deploy/data.sh restore "$ARCHIVE" /srv/mgis
nano .env
```

将 `MGIS_DATA_DIR` 改成脚本输出的完整新路径，例如 `/srv/mgis/restored-abcdefgh`。保留旧目录。先核对未有另一个实例采集同一数据源，再运行以下命令。

```bash
sudo docker compose config --quiet
sudo docker compose run --rm --no-deps mgis check
sudo docker compose up -d --wait --wait-timeout 240
curl -fsS http://127.0.0.1:3000/api/public/summary
```

核对管理端的玩家、轨迹、设置、学习库、时区和上次备份时间。原来用于本机地图源的 `localhost` 在容器里指容器自身，应改为容器实际可达的受信地址。整库恢复会保留原采集开关；在旧服务停用前不要启动带自动采集的新副本。

### 7.3 Linux 停机备份及恢复演练

**Linux**，先确认 `DATA` 与 `docker inspect` 输出的挂载源一致。服务在备份完成后保持停止。脚本要求数据目录和归档父目录均已存在，使用与容器相同的独占目录锁，保留完整数据库及其伴随文件。仅在所有写入者均已关闭时使用，尤其注意未经容器入口启动的进程不持有这把锁。

```bash
cd "$HOME/mgis"
DATA=$(sudo docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/mgis"}}{{.Source}}{{end}}{{end}}' "$(sudo docker compose ps -q mgis)")
printf '%s\n' "$DATA"
sudo docker compose stop mgis
sudo docker compose logs --tail=15 mgis
sudo bash deploy/data.sh backup "$DATA" /srv/mgis/archives
```

记录输出的归档目录，将 `data.tar.gz` 和 `data.tar.gz.sha256` 配对保存在另一台受控机器或加密存储。若只做备份，执行 `sudo docker compose start mgis` 恢复服务。备份时还应单独安全保存 `.env`、密码文件、实际 Git 提交和 Caddy 配置。

**恢复演练**先解压到新目录，保留当前库和配置。将 `BACKUP` 和 `RESTORED` 分别替换为真实归档目录与脚本输出路径。最后一行只做校验，不启动采集，不修改 `.env`。

```bash
BACKUP='/srv/mgis/archives/替换为实际归档目录名'
sudo bash deploy/data.sh restore "$BACKUP/data.tar.gz" /srv/mgis
RESTORED='/srv/mgis/restored-替换为实际后缀'
sudo env MGIS_DATA_DIR="$RESTORED" docker compose run --rm --no-deps mgis check
```

正式恢复时先停止原服务，备份当前目录，修改 `.env` 中的 `MGIS_DATA_DIR` 指向已验证的新目录，然后 `sudo docker compose up -d --force-recreate --wait --wait-timeout 240`。误恢复可停机后改回旧路径。不要把旧库文件、WAL 和新库文件混在一个目录。

## 8. 可选的访客域名、宿主机 Caddy 和 HTTPS

**已有站点升级时检查缓存策略。** 重新构建容器不会更改宿主机的 Caddy 配置。如果旧的 MGIS 访客站点在 `reverse_proxy` 中使用了 `header_down Cache-Control "private, no-store"`，请备份该站点配置，仅移除这条统一覆盖规则，验证配置后再重载。保留现有域名、访问限制及请求头过滤。应用会让访客首页每次重新验证，带内容哈希的脚本和样式允许浏览器长期复用，瓦片短期缓存，玩家位置、轨迹、统计与管理数据仍使用 `no-store`。不要对整个 `/api/` 开启共享缓存。

**准备开放访客访问时才做这一节**。Compose 不会安装或启动 Caddy。推荐为 MGIS 使用独立子域名并部署在站点根路径，例如 `https://mgis.example.com`，不能直接挂到 `/mgis/` 子路径。域名 A 记录指向服务器公网 IPv4，有可用 IPv6 才设置 AAAA。由宿主机统一管理 80、443 和证书。先完成第 12 节的准入评估，确认没有其他进程冲突，再按证书验证方式开放所需端口。

没有域名时保持两个代理变量为空，继续用 SSH。准备好域名后，从下面三种方式中选一种。公开访客版使用方式一。首次安装时先保持云防火墙关闭网站端口，等配置校验并加载成功后再开放 TCP 80、443，供自动签发证书、HTTP 跳转和 HTTPS 访问使用。不要对公网放行 3000、3001 或开发端口。管理员仍然通过 SSH 隧道访问。

**Linux**，先查询 MGIS 容器所在的独立网桥网关。

```bash
cd "$HOME/mgis"
sudo docker inspect --format '{{range .NetworkSettings.Networks}}{{println .Gateway}}{{end}}' "$(sudo docker compose ps -q mgis)"
nano .env
```

在 `.env` 中将以下示例值换成自己的域名和上一步的网关 IPv4。不要复制示例 IP 作为实际配置。默认 Linux 桥接网络下，宿主机经回环映射进入容器时通常显示为项目网关。若实际 TCP 对端不同，先核实网络拓扑，只信任该代理的准确地址。删除并重建网络后重新核对。

```dotenv
MGIS_PUBLIC_ORIGIN=https://mgis.example.com
MGIS_TRUSTED_PROXY=172.20.0.1
```

```bash
sudo docker compose config --quiet
sudo docker compose up -d --force-recreate --wait --wait-timeout 240
sudo ss -ltnp
```

已有 Caddy 时跳过安装。**以下 Linux 命令只供确定要安装的管理员手动执行**，软件包安装可能自动启动系统服务。来源见 [Caddy 官方安装说明](https://caddyserver.com/docs/install)。

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
sudo chmod a+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

### 方式一，访客直接打开网站，无需账号或密码

[公开访客配置](deploy/Caddyfile.public.example) 只转发到访客端，管理端仍需 SSH 隧道及管理员密码。任何人都可以读取玩家位置、历史轨迹、统计并在本机导出图片和视频。设置、标注、模型管理、原始数据导入导出和备份仍由管理端独立提供。切换前确认愿意公开上述数据，核对第 12 节的资源限制和访问边界。

**Linux，首次安装**。在新版项目根目录执行，编辑时替换域名和访客端口。已有共享口令站点时跳过这组命令。

```bash
sudo install -d -m 0755 /etc/caddy/sites
sudo test ! -e /etc/caddy/sites/mgis.caddy &&
  sudo install -o root -g caddy -m 0640 deploy/Caddyfile.public.example /etc/caddy/sites/mgis.caddy
sudoedit /etc/caddy/sites/mgis.caddy
```

**Linux，从共享口令版切换**。只更新 Docker 镜像不会移除宿主机的登录框。先更新到包含公开配置的版本。在项目根目录执行，以下示例适用于原站点配置为 `/etc/caddy/sites/mgis-beta.caddy` 且 Caddy 主文件已经导入该目录的服务器。先核对域名和访客端口，将 `mgis.example.com` 换成实际域名，端口按需替换 `3000`。原配置备份在导入目录之外，不要重复定义同一域名。不会删除已有口令哈希。

```bash
sudo bash -eu <<'PUBLIC'
site=/etc/caddy/sites/mgis-beta.caddy
test -f "$site"
grep -q 'basic_auth' "$site"
backup=$(mktemp -d /srv/mgis/caddy-backup.XXXXXXXX)
cp -a "$site" "$backup/site"
echo "原站点备份在 $backup/site"
domain=mgis.example.com
test "$domain" != mgis.example.com || { echo '请先替换域名'; exit 1; }
port=3000
sed -e "s/mgis[.]example[.]com/$domain/g" -e "s/:3000/:$port/g" deploy/Caddyfile.public.example > "$backup/public"
install -o root -g caddy -m 0640 "$backup/public" "$site"
if ! (sudo -u caddy -H caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && systemctl reload caddy); then
  cp -a "$backup/site" "$site"
  echo "未能切换，已恢复原配置文件"
  exit 1
fi
PUBLIC
```

回退时将上述输出的备份路径替换下面的示例路径，随后验证和重载。原口令哈希必须仍在原处。

```bash
sudo cp -a /srv/mgis/caddy-backup.XXXXXXXX/site /etc/caddy/sites/mgis-beta.caddy &&
  sudo -u caddy -H caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile &&
  sudo systemctl reload caddy
```

### 方式二，按固定出口 IP 放行

[固定 IP 站点示例](deploy/Caddyfile.example) 默认只允许文档保留地址 `192.0.2.10/32`。在实际文件中替换域名、访客回环端口和内测人员的固定出口 IP，多个地址用空格分隔。示例要求客户端直接连到 Caddy，不适用于前置 CDN 或另一级代理。

```bash
sudo install -d -m 0755 /etc/caddy/sites
sudo cp -n deploy/Caddyfile.example /etc/caddy/sites/mgis.caddy
sudoedit /etc/caddy/sites/mgis.caddy
```

### 方式三，保留邀请制内测口令

[共享口令站点示例](deploy/Caddyfile.beta.example) 使用 Caddy 2.8 及以上版本的 [basic_auth](https://caddyserver.com/docs/caddyfile/directives/basic_auth)。浏览器弹出登录框时用户名填 `beta`，密码使用独立的内测口令。进入后仍是普通访客，所有获准者都能查看完整位置及轨迹。仅邀请相互信任的小组。不要复用管理员密码，不要将口令放入网址、Git、聊天记录或前端代码。

**Linux，首次准备**。已有 `/srv/mgis/beta/mgis-beta` 和站点模板时跳到下一段。以下命令使用独立目录，遇到已有目录会停止。

```bash
cd "$HOME/mgis"
sudo bash -eu -o pipefail <<'BETA'
umask 077
mkdir -m 0700 /srv/mgis/beta
install -m 0600 deploy/Caddyfile.beta.example /srv/mgis/beta/
cd /srv/mgis/beta
openssl rand -base64 18 | tr '+/' '-_' > visitor-password
hash=$(caddy hash-password --algorithm bcrypt < visitor-password)
printf 'beta %s\n' "$hash" > mgis-beta
BETA
```

**Linux，使用已准备的文件**。只在自己的 SSH 终端用 `sudo cat /srv/mgis/beta/visitor-password` 查看口令。确认已存入密码管理器并能取回后，可删除这一个明文文件。Caddy 只需要哈希文件。下面按官方服务用户组 `caddy` 配置。将站点内的 `mgis.example.com` 换为实际域名，端口与 `MGIS_VISITOR_PORT` 一致。不要加入管理端口。已有同名站点时先核对内容，避免重复定义同一域名。

```bash
sudo bash -eu <<'SITE'
test ! -e /etc/caddy/credentials/mgis-beta
test ! -e /etc/caddy/sites/mgis-beta.caddy
install -d -o root -g caddy -m 0750 /etc/caddy/credentials
install -d -m 0755 /etc/caddy/sites
install -o root -g caddy -m 0640 /srv/mgis/beta/mgis-beta /etc/caddy/credentials/mgis-beta
install -o root -g caddy -m 0640 /srv/mgis/beta/Caddyfile.beta.example /etc/caddy/sites/mgis-beta.caddy
SITE
sudoedit /etc/caddy/sites/mgis-beta.caddy
```

哈希文件不要放入站点通配导入目录。口令泄露或有人退出时需要整组换密。用 `caddy hash-password --algorithm bcrypt` 在终端交互输入新口令，将输出的哈希替换到 `/etc/caddy/credentials/mgis-beta` 的 `beta` 后面，同步更新暂存的哈希并清理旧明文。按下节校验和重载后，使用全新隐私窗口确认旧口令失效。共享口令无法单独撤销某个人的权限。

### 首次安装时校验并加载站点

```bash
sudo cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%Y%m%d%H%M%S)"
sudoedit /etc/caddy/Caddyfile
```

保留已有站点和全局配置。新安装时移除自带的 `:80` 欢迎页示例。仅在主文件尚未包含该目录时，在站点块外单独增加一行，避免重复导入。

```caddyfile
import /etc/caddy/sites/*.caddy
```

```bash
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile &&
  sudo systemctl reload caddy
sudo journalctl -u caddy -n 50 --no-pager
```

**Windows PowerShell，证书签发后**。换成实际 HTTPS 域名。公开访客版用全新隐私窗口访问时应直接进入地图。以下第一条应返回摘要，第二条为 404。固定 IP 方式下，获准的客户端应能读取摘要，访问设置应为 404，未授权来源应为 403。共享口令方式下，以下两条不带口令的请求都应为 401。不要向访客域名发送管理员密码。

```powershell
curl.exe -fsS https://mgis.example.com/api/public/summary
curl.exe -s -o NUL -w "%{http_code}\n" https://mgis.example.com/api/settings
```

共享口令方式再做以下检查。按提示输入内测口令，摘要应可读取，设置和原始数据导出应为 404。最后关闭手机 Wi-Fi，用移动数据和隐私窗口验证登录、热力图、轨迹回放及玩家统计。只在域名正确、HTTPS 证书有效时输入口令。

```powershell
curl.exe --user beta -fsS https://mgis.example.com/api/public/summary
curl.exe --user beta -sS -o NUL -w "%{http_code}\n" https://mgis.example.com/api/settings
curl.exe --user beta -sS -o NUL -w "%{http_code}\n" https://mgis.example.com/api/database/export
```

- [Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) 保留 Host，生成转发协议与主机头。应用按实际 TCP 对端、精确域名、HTTPS 协议和请求 Origin 校验，拒绝来源不匹配的请求。不会把 X-Forwarded-For 当作登录身份。访客服务不接收管理权限，示例也剥离 Cookie、Authorization 和上游 Set-Cookie。管理端拒绝转发头，只允许本地 Host 和同源请求。`/healthz` 留给回环探针。
- 前端 API、瓦片、铁路、动态热力数据和 Web Worker 均从本站根路径获取。服务端按保存的地址访问地图和铁路，无须浏览器访问私有上游。图片与视频在浏览器生成。管理端文件上传下载走 SSH 隧道，保留原有 512 MiB JSON 上限。UUID、头像和 NameMC 涉及外部 HTTPS 服务。上线时实测浏览器兼容性、证书、文件大小和网络出口。
- 其他网站放在自己的代码目录，使用不同的 Compose 项目名、独立 `.env`、密钥文件、数据路径、端口与默认网络。让同一个宿主机 Caddy 通过不同域名转向各自端口，不要加入共用的 Docker 网络或复用 MGIS 数据挂载。

## 9. 指定版本更新与回滚

**Linux**。使用同一个终端依次执行。更新前记录当前 Git 提交、镜像和真实挂载路径。若有未提交修改先停止更新，单独处理差异，不要强制重置工作树。不要在维护窗口启动另一个采集实例。

**从 0.9.1 升级到 0.9.2**。保留现有配置和数据目录，按下方通用步骤停机归档。新版本首次启动时会补建乘车、时段导出等数据表，另有地图缓存文件。请预留磁盘空间，无需再次初始化或导入。

**仅在需要回到新版 v0.9.1 时**。该版本曾沿用同一标签更新。若本机的 `v0.9.1` 指向 `5573211`，按下方命令核对远端标签与已发布的 0.9.1 提交，再单独更新本地旧标签。首次安装或标签已更新时跳过这一步。此操作不切换工作目录，后续仍需备份并重建程序。

```bash
(
  set -eu
  cd "$HOME/mgis"
  OLD_TAG=ed374c45852d2708cbf3b0a803fc2c9fc096521c
  test "$(git rev-parse refs/tags/v0.9.1)" = "$OLD_TAG"
  git fetch --no-tags origin refs/tags/v0.9.1
  TARGET=17d4fe5d440dedc1ed09c3de7bdf34338d52b3fc
  test "$(git rev-parse 'FETCH_HEAD^{commit}')" = "$TARGET"
  git update-ref refs/tags/v0.9.1 "$(git rev-parse 'FETCH_HEAD^{tag}')" "$OLD_TAG"
)
```

**通用更新步骤**

```bash
cd "$HOME/mgis"
git status --short
git fetch --tags origin refs/heads/mgis-web:refs/remotes/origin/mgis-web
git tag --list 'v*' --sort=-creatordate | head -n 10
NEW='v0.9.2'  # 升级到其他版本时替换这里的标签
git rev-parse --verify "$NEW^{commit}"
```

先确认找得到目标版本，且包含部署文件。**保留旧镜像和旧配置，停机做备份**。以下代码末尾会打印回滚目录和整库归档目录，请记下两者。需要更新窗口结束后仍可使用的备份，请另存异地。

```bash
(
  set -eu
  test -z "$(git status --porcelain)"
  ID=$(sudo docker compose ps -q mgis)
  test -n "$ID"
  DATA=$(sudo docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/mgis"}}{{.Source}}{{end}}{{end}}' "$ID")
  test -n "$DATA"
  STAMP=$(date -u +%Y%m%dT%H%M%SZ)
  ROLL="/srv/mgis/archives/rollback-$STAMP"
  sudo mkdir -m 0700 "$ROLL"
  git rev-parse HEAD | sudo tee "$ROLL/commit" >/dev/null
  sudo docker inspect --format '{{.Config.Image}}' "$ID" | sudo tee "$ROLL/image-name" >/dev/null
  sudo docker image tag "$(sudo docker inspect --format '{{.Image}}' "$ID")" "mgis-rollback:$STAMP"
  sudo cp .env "$ROLL/env"
  echo "回滚目录 $ROLL"
  sudo docker compose stop mgis
  sudo docker compose logs --tail=10 mgis
  sudo bash deploy/data.sh backup "$DATA" /srv/mgis/archives
)
```

核对日志和备份成功后再切换版本。保留现有 `.env`，逐项对照新示例补充新增项。不要用示例覆盖生产配置。以下命令使用同一个 `NEW`。

```bash
git switch --detach "$NEW"
git log -1 --oneline
cat .env.example
nano .env
sudo docker compose config --quiet
sudo docker compose build --pull mgis
sudo docker compose run --rm --no-deps mgis check
sudo docker compose up -d --wait --wait-timeout 240
sudo docker compose logs --tail=30 mgis
curl -fsS http://127.0.0.1:3000/api/public/summary
```

核对玩家数、地图、轨迹、管理端配置、采集及备份。上面的构建和重建不会清空宿主机目录。若目标版本声明需要迁移数据格式，先在独立副本中验证其专用迁移流程。

**程序回滚**。把时间换成回滚目录名的实际后缀。保留更新后的 `.env` 副本，恢复旧版本代码、配置和镜像标签。失败版本尚未启动时也要检查是否仍有容器在运行。

```bash
cd "$HOME/mgis"
STAMP='替换为实际UTC时间'
ROLL="/srv/mgis/archives/rollback-$STAMP"
(
  set -eu
  sudo docker compose stop mgis
  sudo docker image inspect "mgis-rollback:$STAMP" --format '{{.Id}}'
  git switch --detach "$(sudo cat "$ROLL/commit")"
  sudo cp .env "$ROLL/env-after-update-$(date -u +%Y%m%dT%H%M%SZ)"
  TEMP_ENV=$(mktemp .env.rollback-XXXXXXXX)
  sudo cat "$ROLL/env" > "$TEMP_ENV"
  test -s "$TEMP_ENV"
  sudo docker compose --env-file "$TEMP_ENV" config --quiet
  mv "$TEMP_ENV" .env
  sudo docker image tag "mgis-rollback:$STAMP" "$(sudo cat "$ROLL/image-name")"
  sudo docker compose run --rm --no-deps mgis check
)
```

如果旧版本能读取现有库，优先保留这些数据。若数据格式不兼容、数据库被破坏或误导入，先备份故障目录，再按第 7.3 节恢复更新前的归档到**新目录**并切换 `MGIS_DATA_DIR`。旧快照不包含快照之后的新记录，保留原目录以便后续核对。确认 `check` 成功后启动旧镜像。

```bash
sudo docker compose up -d --no-build --pull never --force-recreate --wait --wait-timeout 240
sudo docker compose ps
curl -fsS http://127.0.0.1:3000/api/public/summary
```

不要在回滚窗口执行镜像清理。若更新修改了 Caddy 配置，同时恢复旧站点文件，再验证并平滑重载。

## 10. 整站迁移到另一台 Linux 服务器

1. **旧服务器**记录 `git rev-parse HEAD`，在管理端暂停采集，按第 7.3 节停机归档。另存 `.env`、站点文件和所需的密码材料，不把密钥放进 Git。旧站保持停止。
2. **新服务器**按第 2 至 4 节配置相同代码版本和独立目录，构建镜像，先不初始化、不启动。建议生成新管理员口令，按原配置核对端口。迁移文件可先在新服务器创建私有接收目录。

```bash
install -d -m 0700 "$HOME/mgis-transfer"
```

3. **旧服务器**用自己的 SSH 账号传输归档。修改归档目录和新主机连接参数。示例将文件临时放在当前用户的私有目录，请确认有足够空间。

```bash
BACKUP='/srv/mgis/archives/替换为实际归档目录名'
STAGE=$(mktemp -d)
sudo install -m 0600 -o "$(id -u)" -g "$(id -g)" "$BACKUP/data.tar.gz" "$BACKUP/data.tar.gz.sha256" "$STAGE/"
scp "$STAGE/data.tar.gz" "$STAGE/data.tar.gz.sha256" ubuntu@203.0.113.10:mgis-transfer/
```

4. **新服务器**恢复到新目录，按脚本输出修改 `.env`，暂时让代理的两项环境变量留空。

```bash
cd "$HOME/mgis"
sudo bash deploy/data.sh restore "$HOME/mgis-transfer/data.tar.gz" /srv/mgis
nano .env
sudo docker compose run --rm --no-deps mgis check
sudo docker compose up -d --wait --wait-timeout 240
```

5. 用 SSH 隧道核对点数、配置和轨迹，按第 8 节重新确定网关，部署受限站点并更新 DNS。确认旧服务器停采后，再在新机恢复采集。保留原站和备份到验证结束。需要退回时先停止新站，确认两边记录差异再切回。迁移成功后按保留策略处理临时传输副本。

## 11. 独立验收

**Windows PowerShell，网站工作树**，无需 Docker。安装依赖后按顺序执行。

```powershell
npm run lint
npm test
npm run build
npm run test:deploy
npm run test:web
npm run test:heat
```

`test:deploy` 使用临时目录、模拟 Dynmap 和铁路服务，验证实际生产构建的初始化拒绝条件、无浏览器采集、权限、反代请求头、健康检查、自动与手动备份、整目录复制和 JSON 恢复。Windows 上通过测试进程派发 Node 信号事件，Linux 上发送真实 SIGTERM 和 SIGINT。`test:web` 和 `test:heat` 使用 Chrome、模拟数据和临时库。`test:map` 和 `test:video` 需要真实的 `DYNMAP_URL`、`RAILWAY_URL` 并主动访问上游，日常验收不要对正式地图源重复采集。

**Linux Docker 主机，项目根目录**，建议在首次真实部署前执行。该测试需要网络下载镜像和包，不使用正式地图源。它使用随机 Compose 项目、空环境文件、两个临时回环端口、临时口令和临时库。构建后导入一名模拟玩家和一条轨迹，验证独占锁、停机归档、恢复副本校验、重建后的配置和点数。清理限于这个测试项目和脚本创建的临时目录。

```bash
cd "$HOME/mgis"
sudo bash deploy/smoke.sh
```

## 12. 故障排查、危险操作和内测门槛

| 现象 | 优先检查 |
| --- | --- |
| 启动循环、数据库不可用 | 先 `sudo docker compose stop mgis`。检查实际挂载、主库大小、可用磁盘和 UID，停机执行 `check`。空目录不等于新安装。不要用 `init` 修复故障 |
| 提示目录被锁 | 查 `sudo docker ps` 和 `sudo lslocks`，确认其他项目、旧实例或维护命令是否正在使用同一目录，不要删 SQLite 辅助文件 |
| 权限不足 | `sudo namei -l /srv/mgis/data/tracker.sqlite`、`sudo ls -ln /srv/mgis/secrets`。修正本项目专用目录和文件的所有者。不要递归更改其他网站或整个 `/srv` |
| 端口占用、访问错误站点 | `sudo ss -ltnp`，更换 `.env` 的宿主机端口，重建容器并修改 Caddy 或 SSH 隧道目标 |
| 管理端 401 或 403 | 401 需要 HTTP Basic。使用 SSH 隧道和支持登录框的浏览器，检查密码文件。403 检查 Host、Origin，避免走代理 |
| HTTPS 403 或 502 | 检查内测出口 IP、域名、Caddy 转发目标、可信网关与协议；核对 Caddy 日志和本机 `/healthz`。不要开启通配跨域 |
| 热力图为空、铁路不显示 | 默认只看 24 小时，先切换“全部”。检查世界、来源网址、服务器 DNS 和出站访问、证书、时钟及采集状态。不要在健康检查里重复请求上游 |
| 构建失败或训练不可用 | 确认主机架构、镜像拉取、PyPI 和 npm 连通性、磁盘和内存。检查 Python wheel 和 OpenMP，避免复用 Windows 虚拟环境 |
| 大库导入失败、服务卡顿 | 检查 512 MiB 限制和内存。大库用停机整目录迁移。达到 25000 点后，统计接口使用一个只读工作线程。最多同时受理 8 个不同查询，超出时稍后重试。检查 CPU、内存及 WAL 占用，勿直接扩容采集实例 |

**有丢数据风险的操作**包括删除、覆盖或误挂载宿主机目录，写入时复制主库，丢弃 WAL/SHM，强杀进程，混用不同时间的主库和学习库，导入筛选 JSON，清空记录，屏蔽玩家，降低历史点数上限或自动备份槽位。`docker compose down` 默认不删除这里的 bind mount，但会移除项目网络，重建时可能改变网关。避免使用 `down -v`、全机清理命令和无范围的递归删除。不要直接编辑 SQLite，也不要向外分享含设置和源网址的备份。

**公开内测之前逐项处理**

- 当前是单管理员口令加 SSH，访客无应用级身份认证。公开模式下所有人都能访问访客端。限制名单内测时改用共享口令、固定 IP 白名单或 VPN。对管理端制定账号撤销、多因素验证、登录限速、操作审计与密钥轮换方案。未经评审不把管理端接到公网。
- 核对 HTTPS、站点隔离、真实代理链和防火墙。限制容器外连，阻止访问云元数据和无关内网服务，审核管理员输入及导入备份里的地图源网址。应用目前不提供完整的上游地址白名单。
- 对重型查询、瓦片请求、大文件导入、训练、备份和磁盘用量设置监控、告警、并发与频率限制。验证预期并发下的 CPU、内存、SQLite 读写延迟和上游配额。明确单机故障期间可接受的采集空档，定期验证异机恢复。
- 访客页面会向浏览器传输精确坐标和历史时间，禁用原始文件导出无法阻止自行记录。确认参与者知情、数据保留政策和第三方头像服务的使用范围。核查发布版本、依赖和基础镜像的安全公告。

以上防护未完成时保持回环端口和受限访问。生产入口没有提供开放互联网所需的完整用户系统或抗滥用能力。

# AI助手

通用中文 AI 助手，支持答疑、写作、编程、图片理解和经确认的文件/命令操作。服务端共享会话，网页、Windows、Android 客户端连接同一个服务。

## 当前功能

- OpenAI Chat Completions 兼容接口，流式回复。
- 获取并保存全部模型、下拉选择、手动填写模型 ID、聊天顶部切换模型。
- 每次请求向模型提供当前请求的模型 ID；网关别名不保证真实底层版本。
- 上传/粘贴 PNG、JPEG、WebP，发送前预览和移除。每张 4 MiB，每条最多 4 张，每个会话累计 12 张。
- 聊天与图片持久保存，重启后恢复历史。
- 文件读取、写入、Linux 命令执行，每次工具调用都等待确认；可拒绝或取消任务。

当前是单用户服务，同一时间运行一个任务。模型选择是全局设置；任务进行中不能切换。模型列表不保证图片或工具调用兼容性。

## Docker Compose 安装（推荐）

镜像：[服务端](https://hub.docker.com/r/junjie11/ai-assistant) · [工具执行器](https://hub.docker.com/r/junjie11/ai-assistant-runner)。支持 amd64 / arm64。需要 Docker 和 Docker Compose，无需本地编译。

### 1. 创建配置

新建 `ai-assistant` 部署文件夹，在里面创建 `compose.yaml`，粘贴以下内容。也可以下载 [compose.images.yaml](compose.images.yaml)，保存为 `compose.yaml`。

```yaml
services:
  server:
    image: junjie11/ai-assistant:latest
    restart: unless-stopped
    ports:
      - "5080:5080"
    environment:
      # 首次启动前填写自己的密码（8–128字符）；密码中的 $ 写成 $$。
      ADMIN_PASSWORD: "请改成你自己的登录密码"
      RUNNER_TOKEN: "b1e041f66ff9b104e24cca165d3fcedc850c5e9de7645c13e59db7a8a418e0cf"
      RUNNER_URL: http://runner:5081
      DATA_DIR: /data
    volumes:
      - ./data:/data
    networks: [public, execution]
    depends_on: [runner]
    security_opt: ["no-new-privileges:true"]
    cap_drop: [ALL]
    mem_limit: 512m
    cpus: 1
    pids_limit: 100
  runner:
    image: junjie11/ai-assistant-runner:latest
    restart: unless-stopped
    environment:
      RUNNER_TOKEN: "b1e041f66ff9b104e24cca165d3fcedc850c5e9de7645c13e59db7a8a418e0cf"
    volumes:
      - ./workspace:/workspace
    networks: [execution]
    read_only: true
    tmpfs:
      - /tmp:size=256m,mode=1777
    security_opt: ["no-new-privileges:true"]
    cap_drop: [ALL]
    mem_limit: 2g
    cpus: 2
    pids_limit: 100
networks:
  public: {}
  execution:
    internal: true
```

直接修改 Compose 中的 `ADMIN_PASSWORD` 为自己的管理密码（8–128 字符），无需创建 `.env`。请保留引号；密码包含 `$` 时，在 Compose 中写成 `$$`，登录时仍输入单个 `$`。不要将填写了真实管理密码的配置提交到公开仓库。

两处 `RUNNER_TOKEN` 已填入同一个随机生成的 64 位十六进制通信密钥，用户无需填写。此示例发布到 GitHub 后密钥也会公开，因此它不是私密凭据；runner 仅连接内部网络，没有映射宿主机端口。自行更换时，两处必须保持一致。

使用 Docker 管理界面时，直接粘贴上面的完整 YAML，修改管理密码后启动即可。

### 2. 启动

在部署文件夹打开终端，执行：

```sh
docker compose pull
docker compose up -d
docker compose ps
```

### 3. 登录使用

打开 `http://服务器IP:5080`；部署在当前电脑时可打开 `http://localhost:5080`。首先显示独立登录页面，输入 Compose 中设置的管理密码后才能进入聊天和设置。网页自动使用当前服务器地址，无需填写服务地址。登录状态恢复时会先验证；退出、会话过期或服务器重启后需重新登录，聊天与模型接口始终要求有效登录凭据。

在设置中填写模型 API 地址（通常以 `/v1` 结尾）和 API Key，点击“获取模型列表”，选择模型并保存。不要填写完整 `/chat/completions` 路径。图片理解需选择视觉模型。

Windows 和安卓客户端填写同一个服务器地址和管理密码。手机连接另一台设备时请使用服务器局域网 IP 或 HTTPS 域名，不要填写 `localhost`。公网访问应配置 HTTPS。

### 更新和日志

```sh
# 更新镜像和容器
docker compose pull
docker compose up -d

# 查看日志
docker compose logs --tail=100 server runner

# 停止服务，保留本地数据目录
docker compose down
```

`./data` 保存聊天、图片、模型配置和密码哈希，`./workspace` 保存工具文件。路径相对于 Compose 文件所在目录；Docker 管理界面以其实际保存 Compose 文件的位置为准。备份时先停止服务，再复制这两个目录；不要删除它们。

更新时保留自己的管理密码及 `data`、`workspace` 目录。旧版命名卷不会自动迁移到本地目录，迁移方法见下方“数据与旧版本升级”。如果保留配置文件名 `compose.images.yaml`，上述命令均需使用 `docker compose -f compose.images.yaml ...`。

### 从源码构建（开发者）

克隆仓库，把 `.env.example` 复制为 `.env`，设置密码和内部密钥，使用仓库原有的 `compose.yaml` 执行：

```sh
docker compose up -d --build
```

更换模型服务商时请同时填写对应的密钥。密钥留空会保留当前密钥。图片会发送给配置的模型服务。

## 密码管理

首次启动时，服务端使用 `ADMIN_PASSWORD` 初始化密码，将加盐 scrypt 哈希保存到持久化数据目录，不保存明文密码。完成初始化后可以清空环境变量；已有密码时，该变量不会覆盖保存的密码。请在登录后的设置界面修改密码，修改后其他设备需要重新登录，当前设备保留登录。

登录会话最多保持 7 天。退出登录会撤销当前会话；服务重启会使所有登录会话失效，聊天记录不受影响。不要在公开网络使用明文 HTTP 传输密码。

忘记密码时，需要由部署管理员先停止 server 并备份数据目录，在 `./data` 中只移走 `auth.json`（保留会话状态与图片），设置新的 `ADMIN_PASSWORD` 后重新创建 server 容器。新密码会重新初始化；不要删除整个数据目录。普通重启或修改环境变量不能重置已有密码。

旧版升级须在 `.env` 中加入 `ADMIN_PASSWORD`，并使用新版 Compose 配置。首次升级会保留历史会话并初始化密码。旧的 `APP_TOKEN` 不再使用，可以从配置删除；旧客户端需更新到密码登录版本。

## Docker Hub 镜像

已提供服务端与执行器两套镜像构建，以及拉取镜像的独立 Compose 配置。发布步骤见 [DOCKER.md](DOCKER.md)。GitHub 工作流只有手动勾选发布才会推送镜像，本项目不会自动发布到你的账号。

## 上传 GitHub 并生成客户端

详细步骤见 [CLIENTS.md](CLIENTS.md)。把本目录内容放到仓库根目录，必须包含 `.github/workflows`，不能只上传压缩包。可用 GitHub Desktop 提交整个目录，避免网页上传漏掉隐藏文件。

Windows 构建产物为安装程序和免安装程序，Android 为可侧载的测试 APK。两者都是连接服务端的客户端，安装后填写服务地址和管理密码登录。不要把模型密钥或聊天数据提交到仓库。

## 数据与旧版本升级

镜像部署使用 Compose 文件旁的 `data/` 与 `workspace/` 目录，启动时会在不存在时创建。迁移部署位置时，连同这两个目录一起移动。备份需包含两个目录，且建议停止服务后复制以保证一致性。

旧版或源码构建配置使用命名卷 `assistant_data` 和 `assistant_workspace`。切换前先停止旧容器并备份，将原数据卷的**内容**分别复制到 `./data` 和 `./workspace`，保留文件权限，再启动新配置。仅修改 Compose 不会搬运数据；空目录启动会显示为新安装。确认聊天和工具文件完整前不要删除旧卷，也不要执行 `docker compose down -v`。继续使用源码构建配置时，仍需保留原 Compose 项目名以读取原卷。

更新后网页 Ctrl+F5 刷新。客户端界面随安装包内置，网页源码更新后需重新构建客户端。

## 工具环境与限制

`server` 处理聊天与模型接口；`runner` 为独立、无外网的 Linux 执行容器，只访问 `/workspace`。不会控制 Windows/Android 桌面，也不能直接检查宿主机文件。runner 内置 Node.js、Python3、Git，无浏览器、Office 自动化或任意插件。执行命令超时 60 秒，审批最多等待 30 分钟，每个任务最多 12 轮。

客户端通过 HTTP(S) 连接服务端。远程访问使用 HTTPS 或可信私有网络。当前不是多用户权限系统；知道管理密码并登录的人可以操作同一服务的聊天、设置和任务。

## 开发与验证

服务端运行时没有第三方 npm 依赖，Node.js 22+ 可运行测试：

```sh
npm test
```

容器负责完整部署；仅运行 `npm start` 还需自行配置 首次初始化用的 `ADMIN_PASSWORD`、内部 `RUNNER_TOKEN`、`RUNNER_URL` 等环境变量。CI 在 Linux 运行测试并构建容器；客户端构建独立进行。验证边界见 [VALIDATION.md](VALIDATION.md)。

目录：`server/` 服务端，`runner/` 工具执行器，`web/` 共用界面，`desktop/` Windows 壳，`android-shell/` 安卓壳，`tests/` 集成测试。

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
    image: ${DOCKERHUB_NAMESPACE:-junjie11}/ai-assistant:${IMAGE_TAG:-latest}
    restart: unless-stopped
    ports:
      - "5080:5080"
    environment:
      ADMIN_PASSWORD: ${ADMIN_PASSWORD:-}
      RUNNER_TOKEN: ${RUNNER_TOKEN:?请配置至少24字符的内部RUNNER_TOKEN}
      RUNNER_URL: http://runner:5081
      DATA_DIR: /data
    volumes:
      - assistant_data:/data
    networks: [public, execution]
    depends_on: [runner]
    security_opt: ["no-new-privileges:true"]
    cap_drop: [ALL]
    mem_limit: 512m
    cpus: 1
    pids_limit: 100
  runner:
    image: ${DOCKERHUB_NAMESPACE:-junjie11}/ai-assistant-runner:${IMAGE_TAG:-latest}
    restart: unless-stopped
    environment:
      RUNNER_TOKEN: ${RUNNER_TOKEN:?请配置至少24字符的内部RUNNER_TOKEN}
    volumes:
      - assistant_workspace:/workspace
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
volumes:
  assistant_data: {}
  assistant_workspace: {}
```

在同一文件夹创建 `.env` 文件，填写自己的密码和内部随机密钥，不要直接使用示例文字，也不要保存成 `.env.txt`：

```dotenv
ADMIN_PASSWORD='替换为你自己的管理密码'
RUNNER_TOKEN='替换为至少24位的随机字母数字串'
IMAGE_TAG=latest
```

管理密码为 8–128 字符，只在首次启动初始化。`RUNNER_TOKEN` 是两个容器内部通信的密钥，不是用户登录凭据，配置一次即可。

生成内部密钥：Windows PowerShell 执行 `[guid]::NewGuid().ToString('N')`；Linux 执行 `openssl rand -hex 32`。使用 Docker 管理界面时，把 YAML 粘贴到 Compose 项目编辑器，并在项目环境变量设置中填写上述变量。

### 2. 启动

在部署文件夹打开终端，执行：

```sh
docker compose pull
docker compose up -d
docker compose ps
```

### 3. 登录使用

打开 `http://服务器IP:5080`；部署在当前电脑时可打开 `http://localhost:5080`，输入管理密码登录。

在设置中填写模型 API 地址（通常以 `/v1` 结尾）和 API Key，点击“获取模型列表”，选择模型并保存。不要填写完整 `/chat/completions` 路径。图片理解需选择视觉模型。

Windows 和安卓客户端填写同一个服务器地址和管理密码。手机连接另一台设备时请使用服务器局域网 IP 或 HTTPS 域名，不要填写 `localhost`。公网访问应配置 HTTPS。

### 更新和日志

```sh
# 更新镜像和容器
docker compose pull
docker compose up -d

# 查看日志
docker compose logs --tail=100 server runner

# 停止服务，保留数据卷
docker compose down
```

`assistant_data` 保存聊天、图片、模型配置和密码哈希，`assistant_workspace` 保存工具文件。备份应包含两个卷。不要执行 `docker compose down -v`，否则会删除数据。

更新或从源码部署切换到镜像时，先备份，保留原来的 `.env`、部署目录和 Compose 项目名，避免使用新的空数据卷。如果保留配置文件名 `compose.images.yaml`，上述命令均需使用 `docker compose -f compose.images.yaml ...`。

### 从源码构建（开发者）

克隆仓库，把 `.env.example` 复制为 `.env`，设置密码和内部密钥，使用仓库原有的 `compose.yaml` 执行：

```sh
docker compose up -d --build
```

更换模型服务商时请同时填写对应的密钥。密钥留空会保留当前密钥。图片会发送给配置的模型服务。

## 密码管理

首次启动时，服务端使用 `ADMIN_PASSWORD` 初始化密码，将加盐 scrypt 哈希保存到数据卷，不保存明文密码。完成初始化后可以清空环境变量；已有密码时，该变量不会覆盖保存的密码。请在登录后的设置界面修改密码，修改后其他设备需要重新登录，当前设备保留登录。

登录会话最多保持 7 天。退出登录会撤销当前会话；服务重启会使所有登录会话失效，聊天记录不受影响。不要在公开网络使用明文 HTTP 传输密码。

忘记密码时，需要由部署管理员先停止 server 并备份数据卷，在该卷中只移走 `auth.json`（保留会话状态与图片），设置新的 `ADMIN_PASSWORD` 后重新创建 server 容器。新密码会重新初始化；不要删除整个数据卷。普通重启或修改环境变量不能重置已有密码。

旧版升级须在 `.env` 中加入 `ADMIN_PASSWORD`，并使用新版 Compose 配置。首次升级会保留历史会话并初始化密码。旧的 `APP_TOKEN` 不再使用，可以从配置删除；旧客户端需更新到密码登录版本。

## Docker Hub 镜像

已提供服务端与执行器两套镜像构建，以及拉取镜像的独立 Compose 配置。发布步骤见 [DOCKER.md](DOCKER.md)。GitHub 工作流只有手动勾选发布才会推送镜像，本项目不会自动发布到你的账号。

## 上传 GitHub 并生成客户端

详细步骤见 [CLIENTS.md](CLIENTS.md)。把本目录内容放到仓库根目录，必须包含 `.github/workflows`，不能只上传压缩包。可用 GitHub Desktop 提交整个目录，避免网页上传漏掉隐藏文件。

Windows 构建产物为安装程序和免安装程序，Android 为可侧载的测试 APK。两者都是连接服务端的客户端，安装后填写服务地址和管理密码登录。不要把模型密钥或聊天数据提交到仓库。

## 数据与旧版本升级

Compose 卷 `assistant_data` 保存会话、模型设置、图片；`assistant_workspace` 保存执行工具的文件。备份应包含两个卷。不要运行 `docker compose down -v`，该命令会删除卷。

从旧项目升级时，先备份数据，保留自己的 `.env` 和自定义 Compose 配置。**目录改名可能改变 Compose 项目名，从而使用新的空卷。** 最稳妥的方式是将新源码覆盖原部署目录，继续使用原项目。在新目录部署时，用 `docker compose -p 原项目名 up -d --build` 指定原项目名，并核对已有卷与配置。旧版数据格式可以继续读取，不需要修改历史记录。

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

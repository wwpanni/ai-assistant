# Docker Hub 构建与发布

项目包含两个独立镜像：`你的命名空间/ai-assistant` 为聊天服务端，`你的命名空间/ai-assistant-runner` 为工具执行器。两者使用相同版本标签，支持 `linux/amd64`（包括 Intel N100）和 `linux/arm64`。

## 使用 GitHub Actions

1. 将完整源码上传 GitHub，确保仓库根目录包含 `.github/workflows/docker-images.yml`。
2. 在 Docker Hub 创建 `ai-assistant` 与 `ai-assistant-runner` 两个仓库，所属个人账号或组织需要允许你推送。
3. 在 GitHub 仓库 Settings → Secrets and variables → Actions → Repository secrets 中添加：
   - `DOCKERHUB_USERNAME`：有推送权限的 Docker Hub 登录用户名。
   - `DOCKERHUB_TOKEN`：Docker Hub 访问令牌，具有目标仓库写权限。
4. 打开 Actions → **Build Docker Hub images** → Run workflow，填写 `namespace`（Docker Hub 用户名或组织名）和 `tag`（例如 `0.2.0`）。
5. `publish` 默认关闭，此时仅验证两种架构能否构建，不会上传镜像，也不导出下载文件。准备发布时勾选 `publish`，运行成功后两个镜像会出现在 Docker Hub。

工作流只手动触发，不会因普通提交自动推送。不会自动创建 `latest` 标签；需要它时再用 `latest` 运行一次。两次镜像推送不是原子操作，任一构建失败时请修复后重跑并确认两个镜像标签都存在，再部署。

## 拉取镜像部署

下载 `compose.images.yaml`，直接修改其中的 `ADMIN_PASSWORD` 为自己的初始密码，无需 `.env`。默认镜像为 `junjie11/ai-assistant:latest` 和 `junjie11/ai-assistant-runner:latest`；使用自己的镜像时直接修改两处 `image`。

管理密码长度为 8–128 字符，只在首次初始化使用。之后在网页设置中修改密码，Compose 中的值不会覆盖已保存密码。密码中的 `$` 在 Compose YAML 中需写成 `$$`。不要上传填写了真实密码的配置。

两个容器已填写一致的随机通信密钥；公开配置中的密钥不是私密凭据。执行器仅连接内部网络，不映射宿主机端口。更换通信密钥时同步修改两处 `RUNNER_TOKEN`。

执行：

```sh
docker compose -f compose.images.yaml pull
docker compose -f compose.images.yaml up -d
```

打开 `http://服务器IP:5080`，输入密码登录。公网访问请通过 HTTPS 反向代理或可信私有网络。私有 Docker Hub 仓库需要先执行 `docker login`。

升级时重复 pull/up；指定版本时修改两处 `image` 的标签。镜像部署将数据保存到 Compose 文件旁的 `./data` 和 `./workspace`，备份时停止服务并复制两个目录。源码构建仍使用命名卷；切换时先停止服务，将旧卷内容分别复制到上述目录，保留权限后再启动。不会自动迁移旧数据，核对完整前不要删除旧卷。

## 本地构建并推送

具有 Docker Buildx 的环境也可以手动执行，替换命名空间和版本标签：

```sh
docker login
docker buildx create --use
docker buildx build --platform linux/amd64,linux/arm64 -t YOUR_NAMESPACE/ai-assistant:0.2.0 --push .
docker buildx build --platform linux/amd64,linux/arm64 -t YOUR_NAMESPACE/ai-assistant-runner:0.2.0 --push ./runner
```

构建需要联网拉取基础镜像和系统依赖；多架构构建需要相应原生节点或 QEMU。没有写入任何真实账号、令牌、密码或个人数据。运行时密码与模型密钥均从配置/数据卷提供，不烘焙到镜像中。

# AI助手客户端构建

将本目录作为 GitHub 仓库根目录上传，保证 `.github/workflows` 位于仓库根目录。Windows 与 Android 客户端只封装 `web/index.html`、`web/styles.css`、`web/app.js`，通过界面配置的服务器地址连接远程服务，不在客户端内启动服务器或 Linux runner。

启动客户端先显示独立登录页，在登录页设置服务地址并输入统一管理密码，通过验证后才能进入聊天和设置。服务器自带网页自动使用当前地址，只需要密码，不显示服务地址配置。无需填写 APP_TOKEN，客户端保存登录会话而非明文密码；在设置中修改密码后，其他设备需要重新登录，当前设备保留登录；服务重启后所有设备需要重新登录。旧令牌客户端必须重新构建/更新后才能连接此版本。

## GitHub Actions

打开 GitHub 仓库 **Actions → Build AI助手 clients → Run workflow**。工作流支持手动触发；推送到 `main` 且修改客户端、前端或本工作流时触发；推送 `v*` 标签时也触发（GitHub 标签推送不应用路径过滤）；相关 Pull Request 也执行构建。

每次成功运行提供三个独立下载项，下载 GitHub artifact ZIP 后解压：

| Artifact 名称 | 内容 |
| --- | --- |
| `AI助手-windows-x64-installer` | `AI助手-0.2.0-x64-setup.exe`，Windows x64 NSIS 安装程序 |
| `AI助手-windows-x64-portable` | `AI助手-0.2.0-x64-portable.exe`，Windows x64 便携程序 |
| `AI助手-android-debug` | `AI助手-android-debug.apk`，可安装的 Android 调试 APK |

Windows 文件名中的版本来自 `desktop/package.json`，不是 Git 标签。工作流只上传 Actions artifacts，不自动发布 GitHub Release。Windows 程序未签名，可能出现系统信誉提示。Android 使用构建机器生成的 debug 签名，不适合商店发布；不同全新 runner 的签名可能不同，更新安装时可能必须先卸载旧 debug 版本（会清除本地配置）。两个 npm 包版本统一为 0.2.0；Capacitor 原生模板仍默认 Android versionName 1.0 / versionCode 1，不会自动读取 npm 版本。正式升级发布需要固定签名密钥、设置原生版本并递增 Android versionCode，以及独立 release 流程。

## 可复现的依赖与本地构建

两个客户端均使用 Node.js 24 和 pnpm **11.28.5**。安装相同版本 pnpm（例如 `npm install --global pnpm@11.28.5`），从仓库根目录进入对应客户端目录后执行命令。请提交两个客户端各自的 `pnpm-lock.yaml`，不要改用 `npm install` 或提交 `node_modules`。

Windows（Windows x64 构建环境）：

```powershell
cd desktop
pnpm install --frozen-lockfile
pnpm run build:win
```

输出位于 `desktop/dist/`，同时包含 NSIS 安装程序和 portable EXE。仅构建便携版可使用 `pnpm run build:portable`。开发运行使用 `pnpm start`。Electron 固定为 40.10.6、electron-builder 为 26.18.0，沿用现有锁文件解析版本；pnpm 配置允许 Electron 必需的安装脚本。

Android（Windows 或 Linux，Java 21、Android SDK Platform 35、Build Tools 35.0.0，配置 `JAVA_HOME` 与 `ANDROID_HOME`，接受 SDK licenses）：

```sh
cd android-shell
pnpm install --frozen-lockfile
pnpm run build:debug
```

脚本复制三个前端资源，首次运行时通过已锁定的 Capacitor 7.6.11 模板生成 `android/`，同步资源并补充 INTERNET 权限及局域网 HTTP 支持，再调用生成的 Gradle wrapper。模板采用 Gradle 8.11.1、Android Gradle Plugin 8.7.2、最低 Android API 23、目标及编译 API 35。本地 APK 位于 `android-shell/android/app/build/outputs/apk/debug/app-debug.apk`；Actions 将其复制为上述 AI助手文件名。`pnpm run open:android` 可在生成项目后用 Android Studio 打开。

生成的 `android/`、`www/`、依赖目录及 APK 不提交版本库。修改 Capacitor 版本或应用 ID 后，应在保留自己必要原生修改的前提下重新生成 Android 工程；当前工程设计为从模板生成，不保存自定义原生工程。

界面名称、安装程序与窗口标题均为 **AI助手**。技术 npm 包名为 `ai-assistant-desktop` / `ai-assistant-android`。保留历史应用 ID `cn.nasassistant.desktop` 和 `cn.nasassistant.app`，避免无必要地改变安装身份；Android 升级还要求相同签名和递增版本号。显示名称的变更不保证桌面本地用户配置目录自动迁移。

## 验证范围与限制

本次已完成 JavaScript 语法、JSON 配置检查，以及两个锁文件的 `pnpm install --lockfile-only --frozen-lockfile --ignore-scripts` 校验。Android 依赖完整安装尝试被本地 Windows 沙箱的符号链接权限限制阻止，未完成原生项目生成。没有在此环境构建或运行 EXE/APK，实际安装及运行结果须以 GitHub Actions 和目标设备验证为准。

锁文件固定 npm 依赖图，Android 原生模板也来自固定 Capacitor 版本；这不等于逐字节一致的离线构建。Actions runner、Node 24 补丁版本、远程 Gradle/Maven/SDK/Electron 下载仍依赖上游可用性，Windows 签名与 Android release 签名尚未配置。已有的服务器测试与容器工作流独立保留。

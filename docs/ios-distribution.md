# OPL Link 的安装与更新

当前实体 Duo 使用 Apple Development 签名版，应用标识保持 `com.onepersonlab.link`。
覆盖安装保留设备数据与配对；卸载可能丢失草稿等本机偏好。

后续测试安装和更新采用 TestFlight。2026-11-16 用户已授权推进该渠道；App Store 正式上架仍单独决定。
build 6 将底层 TLS、断网和超时故障转换为稳定的中文诊断，并继续使用系统 HTTPS 证书验证及自动重连。
Apple Developer 持有签名和 provisioning，App Store Connect 持有应用记录、构建处理与测试人员资格；
仓库只保留非秘密配置，不保存 Apple 密码、API 私钥或开发者会话。

## 构建与提交

每个上传构建递增 `project.yml` 的 `CURRENT_PROJECT_VERSION`，生成并提交 Xcode 工程。
先通过源码测试、模拟器构建与对应原生交互验收，再归档同一源码：

```sh
node scripts/distribute-ios.mjs archive /absolute/private/output
node scripts/distribute-ios.mjs export /absolute/private/output
```

核对归档版本、bundle ID、签名及导出的 IPA 后，提交同一归档：

```sh
node scripts/distribute-ios.mjs upload /absolute/private/output
```

命令使用本机 Xcode 的既有 Apple 账号与自动签名。需要 Apple 本人验证时由用户完成。
上传结果未知时先在 App Store Connect 核对该版本和构建号，不能直接重复上传。
上传成功仍须等待 Apple 处理、完成适用的加密出口合规问答及 TestFlight 测试资格，然后在真实手机安装回读。
第三方加密使用按实际 Noise/WebRTC 功能回答，不预填“仅系统加密”。

## 状态与通知

源码、开发签名安装、TestFlight 上传、处理完成和真实更新分别记录；尚无上传回执时不宣称已可通过 TestFlight 安装。
本版未接入 APNs，后台进展通知仍需 Apple Push 能力、服务凭据和真实送达验证；返回前台继续同步同一电脑状态。

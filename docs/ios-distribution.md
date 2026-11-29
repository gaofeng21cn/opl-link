# OPL Link 的安装与更新

开发签名安装包直接通过覆盖安装保留 Keychain 设备凭据与本机草稿（卸载会清除）。
后续外部测试分发采用 TestFlight，App Store 正式上架另行决定。所有底层 TLS、
断网与超时异常统一映射为清晰可读的中文状态与重试提示。

Apple Developer 持有签名与 provisioning，App Store Connect 持有构建处理与
测试人员资格；仓库仅保留非敏感工程配置，不保存 Apple 密码、私钥或开发者会话。

## 构建、导出与上传

每次上传构建递增 `project.yml` 的 `CURRENT_PROJECT_VERSION` 并重新生成工程，在
源码测试、模拟器构建及原生交互验收通过后通过环境变量传入你的 Apple Developer Team ID 执行同一归档流程（仓库本身不硬编码个人 Team ID）：

```sh
export OPL_APPLE_TEAM_ID=<YOUR_10_CHAR_TEAM_ID>
node scripts/distribute-ios.mjs archive /absolute/private/output
node scripts/distribute-ios.mjs export /absolute/private/output
# 核对归档版本、bundle ID、签名与导出 IPA 后上传：
node scripts/distribute-ios.mjs upload /absolute/private/output
```

上传结果未知时先在 App Store Connect 核对该构建号，严禁盲目重复提交；合规
申报须如实反映 Noise/WebRTC 第三方加密，并在 Apple 处理完成后经真机安装回读。
后台推送（APNs）尚待后续接入，当前返回前台时自动重新同步在线电脑状态。

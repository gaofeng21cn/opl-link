# OPL Link 的安装与更新

开发签名安装包直接通过覆盖安装保留 Keychain 设备凭据与本机草稿（卸载会清除）。
后续外部测试分发采用 TestFlight，App Store 正式上架另行决定。所有底层 TLS、
断网与超时异常统一映射为清晰可读的中文状态与重试提示。

Apple Developer 持有签名与 provisioning，App Store Connect 持有构建处理与
测试人员资格；仓库仅保留非敏感工程配置，不保存 Apple 密码、私钥或开发者会话。

## 出口合规与自动化外测分发

- [project.yml](../project.yml) 已为 `OPLLink` 配置 `ITSAppUsesNonExemptEncryption: false`（对应 App Store Connect 中「标准第三方加密 + 非法国分发」的豁免声明，在加密能力未发生需新增申报的变化时，新上传构建将自动跳过手动「缺少出口合规证明」卡点）。
- 本机一次性配置 **App 管理**（App Manager）权限的 App Store Connect API 密钥后（私钥 `.p8` 存放于 `~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8` 并设置 `chmod 600`，非机密元数据存放于 `~/.config/opl/asc-testflight.json`，也可通过 `OPL_ASC_KEY_ID`、`OPL_ASC_ISSUER_ID`、`OPL_ASC_PRIVATE_KEY_PATH`、`OPL_ASC_BUNDLE_ID`、`OPL_ASC_EXTERNAL_GROUP` 环境变量覆盖；严禁将密钥或配置提交进 Git），执行 `upload` 后会自动等待 Apple 处理完成，自动将该构建同步到手动内测组（如 `OPL Link Internal`）与外部测试组 **`OPL Link External`**、开启自动通知测试员并提交 Beta App 审核：

```json
{
  "issuerId": "<YOUR_ISSUER_ID>",
  "keyId": "<YOUR_KEY_ID>",
  "privateKeyPath": "/Users/<you>/.appstoreconnect/private_keys/AuthKey_<YOUR_KEY_ID>.p8",
  "bundleId": "com.onepersonlab.link",
  "externalGroup": "OPL Link External"
}
```

## 构建、导出、上传与外测分发

每次上传构建递增 `project.yml` 的 `CURRENT_PROJECT_VERSION` 并重新生成工程，在
源码测试、模拟器构建及原生交互验收通过后通过环境变量传入你的 Apple Developer Team ID 执行同一归档流程（仓库本身不硬编码个人 Team ID）：

```sh
export OPL_APPLE_TEAM_ID=<YOUR_10_CHAR_TEAM_ID>
node scripts/distribute-ios.mjs archive /absolute/private/output
node scripts/distribute-ios.mjs export /absolute/private/output
# 核对归档版本、bundle ID、签名与导出 IPA 后上传并自动推至内测组 + OPL Link External：
node scripts/distribute-ios.mjs upload /absolute/private/output --whats-new "本次更新说明"
# 若仅上传 IPA、暂不推外测：
node scripts/distribute-ios.mjs upload /absolute/private/output --no-external
# 对已上传的构建单独触发内/外测同步或只读回读状态（无需 OPL_APPLE_TEAM_ID）：
node scripts/distribute-ios.mjs distribute-external --latest --whats-new "本次更新说明"
node scripts/distribute-ios.mjs distribute-external --version 2.0.0 --build 21 --whats-new "本次更新说明"
node scripts/distribute-ios.mjs status --latest
# 查看或开关外测组 TestFlight 公开链接（不传 --limit 或 --limit max 表示不设额外上限，走 Apple 满额 10,000 人）：
node scripts/distribute-ios.mjs public-link
node scripts/distribute-ios.mjs public-link --enable --limit max
node scripts/distribute-ios.mjs public-link --disable
```

上传结果未知时先运行 `status` 或在 App Store Connect 核对该构建号，严禁盲目重复提交；合规
申报须如实反映 Noise/WebRTC/HPKE 第三方加密，并在 Apple 处理完成后经真机安装回读。
后台推送（APNs）已随端到端加密 Notification Service Extension 接入。

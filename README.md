# 咱家开饭

一款本地优先的家庭点餐与菜谱应用，支持独立安卓 APK 和 GitHub Pages 网页 PWA。默认数据保存在当前设备，也可以连接自己的 Google Sheet 与 Drive，让家人近实时同步。

## 主要功能

- 家庭菜库：新增、编辑、删除、搜索和分类
- 菜谱详情：食材用量、步骤、时间、难度与家庭备注
- 点餐二维码：邀请点餐、提交个人点菜单、主手机扫码汇总
- 最终菜单：确认菜品、分享二维码、按菜谱进入做饭模式
- 离线同步：完整菜库 ZIP 导出、合并导入、导入前恢复点
- 安卓离线版：独立安装、无需访问网站、无需联网权限
- PWA 版：GitHub Pages 自动发布、添加到手机桌面、支持离线打开
- 家庭云同步：Google Sheet 保存数据、Drive 保存压缩照片、Apps Script 负责多人合并
- 旧版迁移：导入 APK 导出的完整 ZIP 后，一键上传至自己的 Google 云空间

## 数据边界

应用数据使用 IndexedDB 保存，安卓包不申请联网权限。网页版只有在用户主动填写 Apps Script 地址并开启家庭云同步后，才会把数据上传至用户自己的 Google Sheet 与 Drive。

## 本地运行

需要 Node.js 22.13 或更高版本。

```bash
pnpm install
pnpm dev
pnpm test
```

## GitHub Pages 网页版

```bash
pnpm mobile:build
```

静态网页生成在 `dist-mobile/`。仓库已经包含 `.github/workflows/pages.yml`；推送到 GitHub 的 `main` 分支后，在仓库设置中将 Pages 来源选择为 GitHub Actions，即可自动发布。

## Google Sheet 家庭同步

同步服务模板位于 `google-apps-script/`。首次配置步骤见其中的 `README.md`。未配置同步地址时，网页仍然是完整的本地离线应用。

## 安卓打包

需要 Java 21 和 Android SDK（API 36）。

```bash
pnpm android:apk
```

生成的调试安装包位于 `android/app/build/outputs/apk/debug/app-debug.apk`。

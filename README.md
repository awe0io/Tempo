<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tempo-icon.png">
    <img src="assets/tempo-icon-light.png" width="112" alt="Tempo 应用图标">
  </picture>
</p>

<h1 align="center">Tempo</h1>

<p align="center">待办、日历、专注和阅读，按你自己的节奏。</p>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p align="center">
  <a href="https://github.com/awe0io/Tempo/releases">下载应用</a> ·
  <a href="https://todo.darker.one">使用指南</a> ·
  <a href="https://github.com/awe0io/Tempo/issues">反馈问题</a>
</p>

Tempo 是一个安静的个人效率应用：把随手想到的事记进收集箱，在日历上安排今天，用番茄钟专注做完，空下来再读读订阅的文章。目前专注做好 iPhone 和 iPad 版。

**不需要注册账号，也不必先搭服务器。** 数据默认只存在你的设备上；需要多设备同步时，再连接自己部署的同步服务。

<table>
  <tr>
    <td align="center" width="20%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/ios/zh/dark/today.png">
        <img src="docs/screenshots/ios/zh/light/today.png" width="180" alt="iOS 界面：今天">
      </picture>
      <br><sub>今天</sub>
    </td>
    <td align="center" width="20%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/ios/zh/dark/inbox.png">
        <img src="docs/screenshots/ios/zh/light/inbox.png" width="180" alt="iOS 界面：收集箱">
      </picture>
      <br><sub>收集箱</sub>
    </td>
    <td align="center" width="20%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/ios/zh/dark/pomodoro.png">
        <img src="docs/screenshots/ios/zh/light/pomodoro.png" width="180" alt="iOS 界面：专注">
      </picture>
      <br><sub>专注</sub>
    </td>
    <td align="center" width="20%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/ios/zh/dark/rss.png">
        <img src="docs/screenshots/ios/zh/light/rss.png" width="180" alt="iOS 界面：阅读">
      </picture>
      <br><sub>阅读</sub>
    </td>
    <td align="center" width="20%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/ios/zh/dark/settings.png">
        <img src="docs/screenshots/ios/zh/light/settings.png" width="180" alt="iOS 界面：设置">
      </picture>
      <br><sub>设置</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>iOS 界面截图，会跟随你的系统深浅色切换。截图由 CI 在模拟器中自动生成。</sub></p>

## 可以做什么

- **随手记录**：把想到的事情放进收集箱，再安排日期、补充备注、标记优先级或完成。
- **安排今天**：结合日历查看当天任务，逾期未完成的事单独列出，不会悄悄消失。
- **专注计时**：使用番茄钟或正计时，设定每日目标，查看一周的专注趋势。
- **集中阅读**：订阅 RSS 来源，筛选、搜索和阅读文章；配置 AI 后可生成摘要、翻译正文。
- **多端同步**：通过自己的服务器同步任务、专注状态和 RSS 阅读状态。
- **贴合系统**：浅色与深色外观；iOS 支持简体中文和英语，并可通过小组件、锁屏实时活动和灵动岛查看专注状态。

## 下载与安装

Tempo 支持 iOS 17 及以上的 iPhone 和 iPad。前往 [GitHub Releases](https://github.com/awe0io/Tempo/releases) 下载以 `iOS-unsigned.ipa` 结尾的文件，用自己的签名方式安装，见 [iOS 安装说明](docs/IOS_PRIVATE_SIGNING.md)。

早期版本还提供过 macOS、Android 和 Windows 客户端，现已停止维护；它们的最后一个安装包仍保留在历史发布中。

## 开始使用

1. **先记下来**：在收集箱新增待办，不必立即整理。
2. **安排日期**：把要做的事情安排到某一天，在“今天”中查看。
3. **开始专注**：iOS 从“工具 → 番茄钟”进入计时；阅读订阅则进入“工具 → RSS”。
4. **按需设置**：在设置中调整外观、日历和专注参数。

任务记录和计时可离线使用；获取新的 RSS 文章、AI 处理和跨设备同步需要联网。更多操作见 [使用指南](docs/CONFIGURATION.md)。

## 在多个设备上使用

同步是可选的。在自己的服务器上 [部署同步服务](docs/DEPLOYMENT.md)，再按 [扫码配对说明](docs/PAIRING.md) 连接 iOS。二维码只从服务器生成，应用不再要求手动输入服务器地址和密钥。

数据默认保存在本机；开启同步后，同步范围内的数据也会保存到你的服务器。同步不能代替备份，请保管好密钥和备份文件。

## 获取更新

在“设置 → 关于 Tempo”检查新版本。iOS 的兼容页面更新会自动下载，并在下次重新启动应用时生效；原生功能更新仍需安装新版 IPA。

覆盖安装前请保留原来的签名方式和本地数据，不要为了更新先卸载应用。

## 帮助与反馈

- [使用与设置](docs/CONFIGURATION.md)
- [自托管同步](docs/DEPLOYMENT.md)
- [iOS 安装与签名](docs/IOS_PRIVATE_SIGNING.md)
- [报告问题或提出建议](https://github.com/awe0io/Tempo/issues)

反馈时请附上 iOS 版本、应用版本、复现步骤和必要截图，不要上传同步密钥、API 密钥或私人任务内容。

## 许可

Tempo 采用 [GNU GPL v3](LICENSE)。第三方组件保留各自许可，详见 [第三方软件声明](THIRD_PARTY_NOTICES.md)。

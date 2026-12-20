window.__ModuleLoader__.load({
  id: '@dsh-skydive/client-ui-settings-skydive',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')

    const zh = {
      nav: 'Skydive',
      intro: '语音与文字驱动的电脑操作模式：持续听、看屏幕、边说边做。更改写入当前配置。',
      linux: 'Skydive 在 Linux 上不可用。',
      error: '无法加载 Skydive 设置。',
      saveError: '无法保存。',
      retry: '重试',
      redownload: '重新下载',
      on: '已开启',
      off: '已关闭',

      // Groups
      groupGeneral: '通用',
      groupGeneralDesc: '启动、快捷键与版本。',
      groupVoice: '语音对话',
      groupVoiceDesc: '持续监听，无需唤醒词；开口即可打断，Skydive 会边说边做。',
      groupScreen: '屏幕与操作',
      groupScreenDesc: '标识、引导标注与长会话自动续新。',
      groupAgent: 'Agent',
      groupAgentDesc: 'Skydive 与后台 Agent 使用的模型、工作区和当前会话状态。',
      groupPrivacy: '权限与隐私',
      groupPrivacyDesc: '系统权限、Access 权限与数据处理方式。',

      // General
      ballTitle: '启用 Skydive',
      ballDescription: '关闭后插件仍在，Computer Use 仍可在主窗口中使用。',
      shortcutTitle: '启动快捷键',
      shortcutDescription: '在任意应用中按下，显示或最小化顶部 Skydive 控件（不会暂停聆听）。连续语音开启时，Ctrl+D 在语音与打字之间切换。',
      versionTitle: '版本与更新',
      versionCurrent: '当前版本 {version}。',
      versionAvailable: '新版本 {version} 可用。',
      versionNow: '更新',
      versionUpdating: '正在更新到 {version}…',
      updateDone: '已更新到 {version}，重启 {name} 后生效。',
      updateDeferred: '{version} 将在退出 {name} 后自动安装，请完全退出后稍等片刻再重新打开。',
      updateInstalling: '更新正在安装中，安装完成前请不要退出 {name}。',
      updateFailed: '更新失败：',
      updateOffline: '无法连接镜像或 npm，请检查网络后重试。',
      updateBuildBlocked: '新版本依赖的安装脚本未获授权，安装已停止。',
      updateAlreadyInstalled: '当前 Harness 不允许覆盖已安装的插件，请在插件页移除后再安装新版本。',
      updateAllowBuilds: '允许安装脚本并重试',
      versionCheck: '检查更新',
      versionChecking: '正在检查…',
      updateAuto: '自动检查更新',
      updateAutoDescription: '每天一次向 npmmirror（失败回退 npm）查询新版本，不发送任何标识信息。',
      updateManual: '当前 Harness 没有提供插件管理服务，请在插件页手动更新。',
      helperTitle: 'Skydive 标识',
      helperDesc: '顶部标识与操作浮层由本机的 helper 进程提供。',
      helperRunning: '运行中',
      helperDisabled: '已停用',
      helperPreparing: '正在准备运行时…',
      helperNotRunning: '未运行',
      helperUnsupported: '不可用',
      helperFailedTitle: 'Skydive 标识没能启动',
      helperFailed: 'Skydive 标识多次退出，已经停止重试。点「重试」立刻再拉起一次。',
      runtimeFailedTitle: 'Skydive 运行时下载失败',
      runtimeFailed: '下载没有完成，所以标识没有出现。点「重新下载」立即接着下——已经下好的部分不会重来，也不用重启应用。',
      runtimePreparingTitle: '正在下载 Skydive 运行时',
      runtimePreparing: '首次使用需要下载约 124–150 MB 的运行时，完成后 Skydive 标识会自动出现。下载被中断或长时间不动时，点「重新下载」立即接着下。',

      // Voice
      voiceTitle: '语音对话',
      voiceDescOn: '由下面的选项决定 Skydive 听什么、说什么；文字输入始终可用。',
      voiceDescOff: '开启后可连续语音对话：持续监听，无需唤醒词。',
      voiceMasterToggle: '连续语音对话',
      voiceOffHint: '语音对话已关闭。开启后可设置连续监听、语音输入和回复播报。',
      continuousTitle: '连续对话模式',
      continuousDescription: '持续监听，无需唤醒词；开口即可打断并说出新指令。Stop 只结束当前任务，不再暂停聆听；用波形/麦克风圆钮或重新开启本项来静音/恢复。',
      commandTitle: '语音输入',
      commandDescription: '把说的话识别成文字，作为消息发送给 Skydive。',
      ttsTitle: '回复播报',
      ttsDescription: '用本地语音模型朗读 Skydive 的回复。',
      ttsSpeedLabel: '语速',
      ttsSpeedHint: '1.0 为原速，最高 3.0。',
      ttsVolumeLabel: '音量',
      ttsVolumeHint: '100% 为模型原始音量，最高可到 200%。',
      voiceModelsTitle: '语音模型',
      voiceModelsDescription: '模型在本机运行，缺少的下载一次后即可离线使用。',
      voiceMicBody: '没有拿到麦克风，语音输入和连续监听都不会生效；文字和屏幕操作照常。',
      voiceMicOpen: '打开「麦克风」设置',
      voiceAsrName: '语音识别（ASR）',
      voiceAsrDesc: 'SenseVoice，本地把语音转成文字。',
      voiceTtsName: '语音合成（TTS）',
      voiceTtsDesc: 'Matcha + Vocos，本地朗读回复。',
      voiceDownloading: '正在下载…',
      voiceReady: '已就绪',
      voiceModelMissing: '未下载 · 约 {size} MB',
      voiceRedownload: '重新下载',
      voiceDownloadAsr: '下载 ASR 模型',
      voiceDownloadTts: '下载 TTS 模型',
      voiceCancel: '取消',
      voiceConfirm: '下载',
      voiceOk: '知道了',
      voiceDownloadTitle: '下载{name}',
      voiceDownloadSource: '来源',
      voiceDownloadSize: '大小：约 {size} MB',
      voicePresent: '模型已经存在，不需要重新下载。',
      asrService: '当前 DeepSeek Harness 没有可用的官方语音识别服务，Skydive 不会另下一份识别模型。',
      voiceProgress: '已下载 {percent}%',
      voiceCancelDownload: '取消下载',

      // Screen & control. Operation border + virtual pointer are configured in the
      // official Computer Use preferences (显示操作动画 / 显示实时预览 / 允许请求使用系统键鼠).
      screenTitle: '标识与标注',
      screenDescription: '顶部 DeepSeek 标识的直径，以及引导标注在屏幕上的默认停留时长。',
      indicatorSizeLabel: '标识大小',
      indicatorSizeOption: '{size}px',
      annotationDurationLabel: '引导标注时长（秒）',
      annotationDurationHint: 'guide_annotate 标注的默认停留时间，范围 1–30 秒。',
      annotationDurationSave: '应用',
      annotationDurationInvalid: '请输入 1–30 之间的秒数。',

      // Long-session performance policy
      contextTitle: '长会话自动续新',
      contextDescription: '会话上下文达到阈值并在新消息前空闲时，Skydive 会自动新开会话释放上下文；旧会话与历史保留，可随时回看。',
      contextToggle: '启用长会话自动续新',
      contextThresholdLabel: '续新阈值（tokens）',
      contextThresholdSave: '应用',
      contextThresholdHint: '默认 100000 tokens，范围 16000–2000000。运行中、带附件或等待审批时不会轮换。',
      contextThresholdInvalid: '请输入 16000–2000000 之间的整数 tokens。',

      // Agent
      overlayTitle: 'Skydive Agent',
      overlayDescription: '与 Skydive 对话、看屏幕和操作电脑时使用的模型与思考强度。',
      backgroundTitle: '后台 Agent',
      backgroundDescription: '新建后台 code_agent 会话使用的模型与思考强度。',
      emptyCatalog: '暂无可用模型。',
      modelLabel: '模型',
      reasoningLabel: '思考强度',
      agentStatusSession: '当前会话：{model}',
      agentStatusReasoning: '思考 {effort}',
      agentStatusContextBoth: '上下文约 {used} / {window} tokens',
      agentStatusContextUsed: '上下文约 {used} tokens',
      agentStatusContextWindow: '上下文窗口 {window} tokens',
      agentStatusAutoRenew: '自动续新 @ {threshold}',
      agentStatusAutoRenewOff: '自动续新已关闭',
      agentPerfHint: '模型与思考强度仍在原有下拉里修改；继承的默认思考强度已降为 low，若要更快可选择更轻的模型或更低的思考强度。',
      workspaceTitle: 'Agent 工作区',
      workspaceDescription: 'Skydive Agent 的新会话会创建在这里。切换后旧目录内容保持不变，也可以随时恢复默认工作区。',
      workspaceCurrent: '当前工作区：',
      workspaceKindDefault: '（默认）',
      workspaceKindCustom: '（自定义）',
      workspaceDefault: '默认',
      workspaceCustom: '自定义',
      workspacePick: '选择…',
      workspacePicking: '选择中…',
      workspacePickFailed: '无法打开系统目录选择器。',
      workspacePickerUnavailable: '当前环境不支持系统目录选择。',
      workspaceUseDefault: '恢复默认工作区',
      workspaceChanged: '工作区已切换。',
      workspaceInvalidPath: '请输入绝对路径。',
      workspaceNotFound: '目录不存在。',
      workspaceNotDirectory: '这个路径不是目录。',
      workspaceNotEmpty: '目录不是空的，请选择一个空目录。',
      workspaceNotReadable: '无法读取这个目录，请检查权限。',
      workspaceRunning: 'Skydive 当前会话正在运行，请等它结束后再修改。',
      workspaceCreateFailed: '切换工作区失败，请重试。',
      workspaceUnavailable: '当前 Harness 不支持修改工作区。',
      workspaceChanging: '正在切换…',
      workspaceDialogTitle: '切换 Agent 工作区',
      workspaceDialogBody: '工作区将从 {old} 改为 {new}。',
      workspaceDialogKeep: '旧工作区中的会话和文件会保持不变，不会被移动或删除。',
      workspaceDialogCancel: '取消',
      workspaceDialogConfirm: '确定',

      // Permissions & privacy
      permissionFallback: '权限设置无法读取，已改为工作区内修改。',
      tccTitle: 'Mac 权限',
      tccDescription: 'Computer Use 需要屏幕录制与辅助功能。点按钮打开系统设置对应页。',
      tccAppHint: '在列表里打开 {name}。',
      tccScreenName: '屏幕录制',
      tccScreenReason: '让 agent 看见当前窗口。',
      tccScreenPath: '系统设置 → 隐私与安全性 → 屏幕录制',
      tccScreenOpen: '打开「屏幕录制」设置',
      tccAccessibilityName: '辅助功能',
      tccAccessibilityReason: '让 agent 点击和输入。',
      tccAccessibilityPath: '系统设置 → 隐私与安全性 → 辅助功能',
      tccAccessibilityOpen: '打开「辅助功能」设置',
      tccMissing: '未开启',
      tccGranted: '已开启',
      tccRelaunch: '已开启，请退出后重开',
      tccFooter: '打开开关后必须完全退出 {name} 再打开。只关主窗口无效。',
      accessTitle: 'Access 权限芯片',
      accessDescription: '面板里的 Access 权限芯片决定 Skydive 能改动多少内容，可随时在面板中切换。',
      accessReadOnly: '仅可查看',
      accessReadOnlyDesc: '只读取屏幕和文件，不修改任何内容。',
      accessWrite: '工作区内修改',
      accessWriteDesc: '只能修改工作区里的文件。',
      accessFull: '完全权限',
      accessFullDesc: '可运行命令并改动工作区外的文件。',
      privacyTitle: '隐私',
      privacyDescription1: '屏幕截图与键鼠操作由本机的 Skydive Helper 执行；语音识别（ASR）与本地 TTS 模型都在本机运行。',
      privacyDescription2: '对话所需的内容（包括你或 Skydive 选用的屏幕画面、语音转写文字）会发送给你在 DeepSeek Harness 中配置的模型服务；该服务如何处理这些内容取决于它自己的隐私规则。',
      privacyDescription3: 'ASR / TTS 模型下载只访问 Hugging Face、hf-mirror 或 npm 镜像；检查更新只向 npm 镜像查询版本号，不发送设备标识。',
    }

    const en = {
      nav: 'Skydive',
      intro: 'A voice-and-text computer-use mode: it keeps listening, sees the screen, and works while you talk. Changes are saved to this profile.',
      linux: 'Skydive is unavailable on Linux.',
      error: 'Could not load Skydive settings.',
      saveError: 'Could not save.',
      retry: 'Retry',
      redownload: 'Download again',
      on: 'On',
      off: 'Off',

      // Groups
      groupGeneral: 'General',
      groupGeneralDesc: 'Launch, shortcut, and version.',
      groupVoice: 'Voice',
      groupVoiceDesc: 'Listens continuously with no wake word. Speak at any time to interrupt — Skydive keeps working while you talk.',
      groupScreen: 'Screen & Control',
      groupScreenDesc: 'Indicator, guidance annotations, and long-session refresh.',
      groupAgent: 'Agent',
      groupAgentDesc: 'Models, workspace, and current session status for Skydive and the background agent.',
      groupPrivacy: 'Permissions & Privacy',
      groupPrivacyDesc: 'System permissions, Access levels, and how data is handled.',

      // General
      ballTitle: 'Enable Skydive',
      ballDescription: 'Turning it off keeps the plugin installed; Computer Use still works in the main window.',
      shortcutTitle: 'Launch shortcut',
      shortcutDescription: 'Press it in any app to show or minimize the top Skydive widget (listening keeps running). With continuous voice on, Ctrl+D switches between Voice and Typing.',
      versionTitle: 'Version & updates',
      versionCurrent: 'Version {version}.',
      versionAvailable: 'Version {version} is available.',
      versionNow: 'Update',
      versionUpdating: 'Updating to {version}…',
      updateDone: 'Updated to {version}. Restart {name} to apply it.',
      updateDeferred: '{version} installs once {name} quits. Quit it fully, wait a moment, then reopen it.',
      updateInstalling: 'The update is installing now. Do not quit {name} until it finishes.',
      updateFailed: 'Update failed: ',
      updateOffline: 'no registry could be reached. Check the network and try again.',
      updateBuildBlocked: 'A dependency of the new version needs install-script approval, so the install stopped.',
      updateAlreadyInstalled: 'This Harness build refuses to install over a plugin that is already installed. Remove it on the Plugins page, then install the new version.',
      updateAllowBuilds: 'Allow these scripts and retry',
      versionCheck: 'Check for updates',
      versionChecking: 'Checking…',
      updateAuto: 'Check for updates automatically',
      updateAutoDescription: 'Asks npmmirror once a day (falling back to npm) for the newest version. Nothing identifying is sent.',
      updateManual: 'This Harness build ships no plugin manager — update from the Plugins page instead.',
      helperTitle: 'Skydive indicator',
      helperDesc: 'The top indicator and operation overlays are provided by the local helper process.',
      helperRunning: 'Running',
      helperDisabled: 'Disabled',
      helperPreparing: 'Preparing runtime…',
      helperNotRunning: 'Not running',
      helperUnsupported: 'Unavailable',
      helperFailedTitle: 'The Skydive indicator could not start',
      helperFailed: 'The Skydive indicator exited repeatedly and stopped retrying. Click Retry to start it again right away.',
      runtimeFailedTitle: 'Skydive runtime download failed',
      runtimeFailed: 'The download did not finish, so the indicator has not appeared. Download again resumes at once — finished parts are kept and no app restart is needed.',
      runtimePreparingTitle: 'Downloading the Skydive runtime',
      runtimePreparing: 'The first launch downloads a roughly 124–150 MB runtime, then the Skydive indicator appears on its own. If the download was interrupted or looks stuck, Download again resumes immediately.',

      // Voice
      voiceTitle: 'Voice',
      voiceDescOn: 'The options below decide what Skydive hears and says; typing always works.',
      voiceDescOff: 'Turn this on for continuous voice conversation: it keeps listening, with no wake word.',
      voiceMasterToggle: 'Continuous voice conversation',
      voiceOffHint: 'Voice conversation is off. Turn it on to set up continuous listening, voice input, and spoken replies.',
      continuousTitle: 'Continuous mode',
      continuousDescription: 'Listens continuously with no wake word; speak at any time to interrupt and give a new instruction. Stop ends the current task and no longer pauses listening; mute or resume with the waveform/microphone button or by turning this on again.',
      commandTitle: 'Voice input',
      commandDescription: 'Transcribes what you say and sends it to Skydive as a message.',
      ttsTitle: 'Spoken replies',
      ttsDescription: 'Reads Skydive replies aloud with the local speech model.',
      ttsSpeedLabel: 'Speed',
      ttsSpeedHint: '1.0 is normal speed; up to 3.0.',
      ttsVolumeLabel: 'Volume',
      ttsVolumeHint: '100% is the model\'s own level; up to 200%.',
      voiceModelsTitle: 'Voice models',
      voiceModelsDescription: 'The models run on this computer. Download anything missing once to use it offline.',
      voiceMicBody: 'No microphone is available, so voice input and continuous listening will not work. Text and screen control still work.',
      voiceMicOpen: 'Open Microphone settings',
      voiceAsrName: 'Speech recognition (ASR)',
      voiceAsrDesc: 'SenseVoice transcribes speech to text locally.',
      voiceTtsName: 'Speech synthesis (TTS)',
      voiceTtsDesc: 'Matcha + Vocos speaks replies locally.',
      voiceDownloading: 'Downloading…',
      voiceReady: 'Ready',
      voiceModelMissing: 'Not downloaded · about {size} MB',
      voiceRedownload: 'Download again',
      voiceDownloadAsr: 'Download ASR model',
      voiceDownloadTts: 'Download TTS model',
      voiceCancel: 'Cancel',
      voiceConfirm: 'Download',
      voiceOk: 'OK',
      voiceDownloadTitle: 'Download {name}',
      voiceDownloadSource: 'Sources',
      voiceDownloadSize: 'Size: about {size} MB',
      voicePresent: 'The model is already present; there is no need to download it again.',
      asrService: 'This DeepSeek Harness has no official speech-recognition service available, so Skydive does not download a separate recognition model.',
      voiceProgress: '{percent}% downloaded',
      voiceCancelDownload: 'Cancel download',

      // Screen & control. Operation border + virtual pointer live in the official
      // Computer Use preferences (operation animations / live preview / system input).
      screenTitle: 'Indicator & annotations',
      screenDescription: 'Diameter of the top DeepSeek indicator, and how long guidance annotations stay on screen by default.',
      indicatorSizeLabel: 'Indicator size',
      indicatorSizeOption: '{size}px',
      annotationDurationLabel: 'Guidance annotation duration (seconds)',
      annotationDurationHint: 'Default time a guide_annotate overlay stays visible, from 1 to 30 seconds.',
      annotationDurationSave: 'Apply',
      annotationDurationInvalid: 'Enter a number of seconds from 1 to 30.',

      // Long-session performance policy
      contextTitle: 'Long-session refresh',
      contextDescription: 'When the conversation context reaches the threshold while idle before a new prompt, Skydive automatically opens a fresh conversation to release context; the old conversation and its history are kept.',
      contextToggle: 'Enable long-session refresh',
      contextThresholdLabel: 'Refresh threshold (tokens)',
      contextThresholdSave: 'Apply',
      contextThresholdHint: 'Default 100000 tokens, range 16000–2000000. Running turns, attachments, and pending approvals are never rotated.',
      contextThresholdInvalid: 'Enter a whole number of tokens from 16000 to 2000000.',

      // Agent
      overlayTitle: 'Skydive Agent',
      overlayDescription: 'Model and reasoning effort for talking with Skydive, reading the screen, and operating the computer.',
      backgroundTitle: 'Background Agent',
      backgroundDescription: 'Model and reasoning effort for new background code_agent sessions.',
      emptyCatalog: 'No models available.',
      modelLabel: 'Model',
      reasoningLabel: 'Reasoning effort',
      agentStatusSession: 'Current session: {model}',
      agentStatusReasoning: 'reasoning {effort}',
      agentStatusContextBoth: 'context ~{used} / {window} tokens',
      agentStatusContextUsed: 'context ~{used} tokens',
      agentStatusContextWindow: 'context window {window} tokens',
      agentStatusAutoRenew: 'auto-renew @ {threshold}',
      agentStatusAutoRenewOff: 'auto-renew off',
      agentPerfHint: 'Model and reasoning effort are still changed in the existing selectors; the inherited default effort is now low. For more speed, choose a lighter model or a lower effort.',
      workspaceTitle: 'Agent workspace',
      workspaceDescription: 'New Skydive Agent conversations are created here. The old directory is left untouched, and you can restore the default workspace at any time.',
      workspaceCurrent: 'Current workspace: ',
      workspaceKindDefault: ' (default)',
      workspaceKindCustom: ' (custom)',
      workspaceDefault: 'default',
      workspaceCustom: 'custom',
      workspacePick: 'Choose…',
      workspacePicking: 'Choosing…',
      workspacePickFailed: 'Could not open the system directory picker.',
      workspacePickerUnavailable: 'This environment cannot open a system directory picker.',
      workspaceUseDefault: 'Restore default workspace',
      workspaceChanged: 'Workspace changed.',
      workspaceInvalidPath: 'Enter an absolute path.',
      workspaceNotFound: 'The directory does not exist.',
      workspaceNotDirectory: 'That path is not a directory.',
      workspaceNotEmpty: 'The directory is not empty. Choose an empty directory.',
      workspaceNotReadable: 'The directory cannot be read. Check its permissions.',
      workspaceRunning: 'The Skydive conversation is running. Wait for it to finish before changing the workspace.',
      workspaceCreateFailed: 'Could not change the workspace. Try again.',
      workspaceUnavailable: 'This Harness build cannot change the workspace.',
      workspaceChanging: 'Switching…',
      workspaceDialogTitle: 'Change Agent workspace',
      workspaceDialogBody: 'The workspace will change from {old} to {new}.',
      workspaceDialogKeep: 'Conversations and files in the old workspace stay unchanged; nothing is moved or deleted.',
      workspaceDialogCancel: 'Cancel',
      workspaceDialogConfirm: 'Confirm',

      // Permissions & privacy
      permissionFallback: 'The permission file could not be read. Access is now Workspace Write.',
      tccTitle: 'Mac permissions',
      tccDescription: 'Computer Use needs Screen Recording and Accessibility. Each button opens that System Settings pane.',
      tccAppHint: 'In the list, turn on {name}.',
      tccScreenName: 'Screen Recording',
      tccScreenReason: 'Lets the agent see the current window.',
      tccScreenPath: 'System Settings → Privacy & Security → Screen Recording',
      tccScreenOpen: 'Open Screen Recording settings',
      tccAccessibilityName: 'Accessibility',
      tccAccessibilityReason: 'Lets the agent click and type.',
      tccAccessibilityPath: 'System Settings → Privacy & Security → Accessibility',
      tccAccessibilityOpen: 'Open Accessibility settings',
      tccMissing: 'Off',
      tccGranted: 'On',
      tccRelaunch: 'On — quit and reopen',
      tccFooter: 'After you turn the switches on, quit {name} fully, then open it again. Closing the main window does not quit.',
      accessTitle: 'Access permission chip',
      accessDescription: 'The Access chip in the panel decides how much Skydive may change. Switch it there at any time.',
      accessReadOnly: 'Read only',
      accessReadOnlyDesc: 'Reads the screen and files without changing anything.',
      accessWrite: 'Workspace write',
      accessWriteDesc: 'Can only modify files inside the workspace.',
      accessFull: 'Full access',
      accessFullDesc: 'Can run commands and modify files outside the workspace.',
      privacyTitle: 'Privacy',
      privacyDescription1: 'Screen capture and keyboard/mouse actions run in the local Skydive Helper; speech recognition (ASR) and the local TTS models run on this computer.',
      privacyDescription2: 'What a conversation needs — including the screen frames you or Skydive choose and transcribed speech — is sent to the model service configured in DeepSeek Harness; how that service handles it is governed by its own privacy terms.',
      privacyDescription3: 'ASR and TTS model downloads only contact Hugging Face, hf-mirror, or the npm mirror; update checks only ask the npm mirror for version numbers and send no device identifiers.',
    }

    // The main window's resolved locale rides <html lang> (dsh-client-locale);
    // a page without it falls back to the browser languages.
    function copy() {
      const lang = `${document.documentElement?.lang || ''}${navigator.language || ''}`
      return lang.toLowerCase().startsWith('zh') ? zh : en
    }

    function h(tag, props, ...children) {
      return React.createElement(tag, props, ...children)
    }

    async function request(path, options) {
      const response = await fetch(path, {
        cache: 'no-store',
        ...options,
        headers: {
          accept: 'application/json',
          ...(options && options.headers ? options.headers : {}),
        },
      })
      const text = await response.text()
      let body = null
      if (text) {
        try {
          body = JSON.parse(text)
        } catch {
          body = { error: text.slice(0, 200) }
        }
      }
      if (!response.ok) {
        const error = new Error(body && body.error ? body.error : 'request failed')
        error.status = response.status
        throw error
      }
      return body
    }

    function findModel(catalog, selection) {
      const groups = catalog && catalog.groups ? catalog.groups : []
      for (const group of groups) {
        if (!selection || group.id !== selection.provider) continue
        for (const model of group.models || []) {
          if (model.id === selection.model) return model
        }
      }
      return undefined
    }

    function Toggle(props) {
      return h('button', {
        type: 'button',
        role: 'switch',
        className: `dsh-skydive-set-switch${props.checked ? ' is-on' : ''}`,
        'aria-checked': props.checked ? 'true' : 'false',
        'aria-label': props.label,
        disabled: props.disabled,
        onClick: () => {
          if (props.disabled) return
          props.onChange(!props.checked)
        },
      })
    }

    /**
     * Model and reasoning effort as two labelled fields. The page uses the same field
     * vocabulary as the rest of the settings, so a picker reads as one value among
     * settings rather than as a bare dropdown pinned to the card's edge.
     */
    function ModelPicker(props) {
      const text = copy()
      const groups = props.catalog && props.catalog.groups ? props.catalog.groups : []
      const current = props.current || { provider: '', model: '' }
      const value = `${current.provider}\u001f${current.model}`
      const known = findModel(props.catalog, current)
      const options = []
      if (!known && current.provider && current.model) {
        options.push(h('option', { key: value, value }, `${current.provider} / ${current.model}`))
      }
      for (const group of groups) {
        options.push(h('optgroup', { key: group.id, label: group.name },
          ...(group.models || []).map((model) => h('option', {
            key: `${group.id}\u001f${model.id}`,
            value: `${group.id}\u001f${model.id}`,
          }, model.name))))
      }
      const efforts = known && known.reasoning ? known.reasoning.efforts || [] : []
      return h('div', { className: 'dsh-skydive-set-model-fields' },
        h('label', { className: 'dsh-skydive-set-field' },
          h('span', { className: 'dsh-skydive-set-field-label' }, text.modelLabel),
          h('span', { className: 'dsh-skydive-set-select-wrap' },
            h('select', {
              className: 'dsh-skydive-set-input',
              'aria-label': props.label,
              disabled: props.disabled || (options.length === 0),
              value: options.length === 0 ? '' : value,
              onChange: (event) => {
                const [provider, model] = String(event.target.value).split('\u001f')
                if (!provider || !model) return
                const next = findModel(props.catalog, { provider, model })
                const effort = next && next.reasoning ? next.reasoning.defaultEffort : undefined
                props.onSelect(effort ? { provider, model, reasoningEffort: effort } : { provider, model })
              },
            }, options.length === 0 ? h('option', { value: '' }, text.emptyCatalog) : options))),
        efforts.length === 0 ? null : h('label', { className: 'dsh-skydive-set-field' },
          h('span', { className: 'dsh-skydive-set-field-label' }, text.reasoningLabel),
          h('span', { className: 'dsh-skydive-set-select-wrap' },
            h('select', {
              className: 'dsh-skydive-set-input',
              'aria-label': text.reasoningLabel,
              disabled: props.disabled,
              value: current.reasoningEffort || known.reasoning.defaultEffort || efforts[0].id,
              onChange: (event) => {
                props.onSelect({ provider: current.provider, model: current.model, reasoningEffort: event.target.value })
              },
            }, efforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id))))))
    }

    function statusText(text, state) {
      if (state === 'granted') return text.tccGranted
      if (state === 'needsRelaunch') return text.tccRelaunch
      return text.tccMissing
    }

    /** The shared card header: a tinted icon, a title with one line of explanation, an optional control. */
    function cardHead(icon, title, description, control) {
      return h('header', { className: 'dsh-skydive-set-head' },
        h('span', { className: 'dsh-skydive-set-head-icon', 'aria-hidden': 'true' }, skydiveIcon(icon)),
        h('div', { className: 'dsh-skydive-set-head-text' },
          h('h4', null, title),
          description ? h('p', null, description) : null),
        control || null)
    }

    /** A top-level switch with its state spelled out. */
    function toggleHead(text, checked, label, disabled, onChange) {
      return h('div', { className: 'dsh-skydive-set-head-control' },
        h('span', { className: 'dsh-skydive-set-head-state' }, checked ? text.on : text.off),
        h(Toggle, { checked, label, disabled, onChange }))
    }

    /**
     * One settings card: icon head, then either a single control on the head line or a
     * body below it. Every row of the page shares this vocabulary.
     */
    function card(options) {
      return h('section', { className: `dsh-skydive-set-card${options.className ? ` ${options.className}` : ''}` },
        cardHead(options.icon, options.title, options.description, options.control),
        options.body ? h('div', { className: 'dsh-skydive-set-card-body' }, options.body) : null)
    }

    /**
     * Why the indicator is not on screen yet: preparing (first-launch runtime), or failed with an
     * action that starts the work over. Nothing shows while the indicator is up or Skydive is off.
     * The failure colour follows a title and a filled button; the waiting tone keeps its own
     * action so an interrupted first download can be restarted without leaving the page.
     */
    function helperNotice(text, snap, disabled, mutate) {
      if (snap.ballEnabled === false) return null
      const retryBall = () => {
        // POST the toggle's own value: the host restarts the helper and grants a fresh download budget.
        void mutate('/.dsh-skydive/ball', { enabled: true })
      }
      const redownload = () => {
        // Cancels the attempt in flight, clears what an interrupted one left behind, and
        // downloads again — no app restart, no waiting out a backoff.
        void mutate('/.dsh-skydive/runtime/redownload', {})
      }
      if (snap.helperError === 'helper-exited') {
        return runtimeNotice(text.helperFailedTitle, text.helperFailed, 'error', text.retry, disabled, retryBall)
      }
      if (snap.helperError === 'runtime-download') {
        return runtimeNotice(text.runtimeFailedTitle, text.runtimeFailed, 'error', text.redownload, disabled, redownload)
      }
      if (typeof snap.helperPhase === 'string' && snap.helperPhase !== '') {
        return runtimeNotice(text.runtimePreparingTitle, text.runtimePreparing, 'wait', text.redownload, disabled, redownload)
      }
      return null
    }

    /** One runtime notice: tone mark, title, body, and a filled action button on the same row. */
    function runtimeNotice(title, body, tone, action, disabled, onClick) {
      return h('section', {
        className: `dsh-skydive-set-notice is-${tone}`,
        role: tone === 'error' ? 'alert' : 'status',
      },
        h('span', { className: 'dsh-skydive-set-notice-mark', 'aria-hidden': 'true' }, tone === 'error' ? '!' : null),
        h('div', { className: 'dsh-skydive-set-notice-main' },
          h('h4', { className: 'dsh-skydive-set-notice-title' }, title),
          h('p', { className: 'dsh-skydive-set-notice-body' }, body)),
        h('button', { type: 'button', className: 'dsh-skydive-set-notice-action', disabled, onClick }, action))
    }

    /** Current version, the newest published one, and the one-click upgrade. */
    function updateCard(text, snap, mutate) {
      const update = snap.update
      // No version means an unknown install layout (a source checkout): stay out of the way.
      if (!update || !update.currentVersion) return null
      const installed = update.installedVersion || update.currentVersion
      const control = update.available
        ? h('button', {
          type: 'button',
          className: 'dsh-skydive-set-button dsh-skydive-set-primary',
          disabled: update.updating,
          onClick: () => { void mutate('/.dsh-skydive/update/install', {}) },
        }, update.updating ? text.versionUpdating.replaceAll('{version}', update.latestVersion || installed) : text.versionNow)
        : h('button', {
          type: 'button',
          className: 'dsh-skydive-set-button dsh-skydive-set-ghost',
          disabled: update.checking,
          onClick: () => { void mutate('/.dsh-skydive/update/check', {}) },
        }, update.checking ? text.versionChecking : text.versionCheck)
      const allowBuilds = update.error === 'build-blocked' && Array.isArray(update.pendingBuilds) && update.pendingBuilds.length > 0
        ? h('button', {
          type: 'button',
          className: 'dsh-skydive-set-button dsh-skydive-set-primary dsh-skydive-set-update-builds',
          onClick: () => { void mutate('/.dsh-skydive/update/install', { approvedBuilds: update.pendingBuilds }) },
        }, text.updateAllowBuilds)
        : null
      return h('section', { className: 'dsh-skydive-set-card dsh-skydive-set-update' },
        cardHead('update',
          text.versionTitle,
          text.versionCurrent.replaceAll('{version}', installed),
          h('div', { className: 'dsh-skydive-set-head-control' }, control)),
        updateNotice(text, snap, update),
        allowBuilds,
        h('div', { className: 'dsh-skydive-set-card-body' },
          h('div', { className: 'dsh-skydive-set-panel' },
            h('div', { className: 'dsh-skydive-set-panel-row' },
              h('div', { className: 'dsh-skydive-set-panel-text' },
                h('h5', null, text.updateAuto),
                h('p', null, text.updateAutoDescription)),
              h('div', { className: 'dsh-skydive-set-panel-switch' },
                h('span', { className: 'dsh-skydive-set-panel-state' }, update.autoCheck === true ? text.on : text.off),
                h(Toggle, {
                  checked: update.autoCheck === true,
                  label: text.updateAuto,
                  disabled: false,
                  onChange: (enabled) => { void mutate('/.dsh-skydive/update/auto', { enabled }) },
                })))),
          update.canUpdate ? null : h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.updateManual)))
    }

    function updateNotice(text, snap, update) {
      if (update.updating) {
        return h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.versionUpdating.replaceAll('{version}', update.latestVersion || update.installedVersion))
      }
      if (update.error) {
        const detail = update.error === 'network'
          ? text.updateOffline
          : update.error === 'build-blocked'
            ? text.updateBuildBlocked
            : update.error === 'already-installed'
              ? text.updateAlreadyInstalled
              : update.error
        return h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, `${text.updateFailed}${detail}`)
      }
      if (update.installing) {
        const app = snap.tcc && snap.tcc.appName ? snap.tcc.appName : 'DeepSeek Harness'
        return h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.updateInstalling
          .replaceAll('{name}', app))
      }
      if (update.deferred) {
        const app = snap.tcc && snap.tcc.appName ? snap.tcc.appName : 'DeepSeek Harness'
        return h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.updateDeferred
          .replaceAll('{version}', update.latestVersion || '')
          .replaceAll('{name}', app))
      }
      if (update.restartRequired) {
        const app = snap.tcc && snap.tcc.appName ? snap.tcc.appName : 'DeepSeek Harness'
        return h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.updateDone
          .replaceAll('{version}', update.installedVersion)
          .replaceAll('{name}', app))
      }
      if (update.available) {
        return h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.versionAvailable
          .replaceAll('{version}', update.latestVersion))
      }
      return null
    }

    /**
     * The Agent workspace is the cwd new Skydive conversations are created in. Switching
     * never moves the old directory: only the pointer in this profile changes.
     */
    function WorkspaceCard({ text, snap, refreshSettings }) {
      const workspace = snap.workspace
      const [busy, setBusy] = React.useState(false)
      const [picking, setPicking] = React.useState(false)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [dialog, setDialog] = React.useState(null)
      if (!workspace || !workspace.path) return null

      function workspaceError(code) {
        if (code === 'workspace-running') return text.workspaceRunning
        if (code === 'workspace-not-empty') return text.workspaceNotEmpty
        if (code === 'workspace-not-found') return text.workspaceNotFound
        if (code === 'workspace-not-directory') return text.workspaceNotDirectory
        if (code === 'workspace-not-readable') return text.workspaceNotReadable
        if (code === 'workspace-create-failed') return text.workspaceCreateFailed
        if (code === 'workspace-invalid-path' || code === 'workspace-not-absolute') return text.workspaceInvalidPath
        if (code === 'workspace-unavailable') return text.workspaceUnavailable
        return code || text.workspaceCreateFailed
      }

      async function pickDirectory() {
        if (busy || picking || dialog) return
        setPicking(true)
        setError('')
        setNotice('')
        try {
          const response = await request('/.dsh-skydive/workspace/pick', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const picked = response && typeof response.path === 'string' ? response.path : ''
          if (picked !== '' && picked !== workspace.path) setDialog({ path: picked, restore: false })
        } catch (cause) {
          const code = cause instanceof Error ? cause.message : String(cause)
          setError(code === 'workspace-picker-unavailable' ? text.workspacePickerUnavailable : text.workspacePickFailed)
        } finally {
          setPicking(false)
        }
      }

      function beginDefault() {
        setError('')
        setNotice('')
        setDialog({ path: workspace.defaultPath, restore: true })
      }

      function cancelDialog() {
        if (busy) return
        setDialog(null)
        setError('')
      }

      async function applyDialog() {
        if (!dialog || busy) return
        setBusy(true)
        setError('')
        try {
          await request('/.dsh-skydive/workspace', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: dialog.path }),
          })
          setDialog(null)
          setNotice(text.workspaceChanged)
          await refreshSettings()
        } catch (cause) {
          const code = cause instanceof Error ? cause.message : String(cause)
          setDialog((prev) => prev ? { ...prev, error: workspaceError(code) } : prev)
        } finally {
          setBusy(false)
        }
      }

      function workspaceDialog() {
        if (!dialog) return null
        return h('div', {
          className: 'dsh-skydive-set-dialog-backdrop',
          onClick: (event) => { if (event.target === event.currentTarget && !busy) cancelDialog() },
        },
          h('div', {
            className: 'dsh-skydive-set-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': text.workspaceDialogTitle,
          },
            h('h3', null, text.workspaceDialogTitle),
            h('p', null, text.workspaceDialogBody
              .replaceAll('{old}', workspace.path)
              .replaceAll('{new}', dialog.path)),
            h('p', { className: 'dsh-skydive-set-muted' }, text.workspaceDialogKeep),
            dialog.error ? h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, dialog.error) : null,
            h('div', { className: 'dsh-skydive-set-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-skydive-set-button dsh-skydive-set-ghost',
                autoFocus: true,
                disabled: busy,
                onClick: cancelDialog,
              }, text.workspaceDialogCancel),
              h('button', {
                type: 'button',
                className: 'dsh-skydive-set-button dsh-skydive-set-primary',
                disabled: busy,
                onClick: () => { void applyDialog() },
              }, busy ? text.workspaceChanging : text.workspaceDialogConfirm))))
      }

      const kind = workspace.custom ? text.workspaceKindCustom : text.workspaceKindDefault
      return h('section', { className: 'dsh-skydive-set-card dsh-skydive-set-workspace' },
        cardHead('folder', text.workspaceTitle, text.workspaceDescription),
        h('div', { className: 'dsh-skydive-set-card-body' },
          h('div', { className: 'dsh-skydive-set-panel dsh-skydive-set-workspace-panel' },
            h('div', { className: 'dsh-skydive-set-workspace-top' },
              h('p', { className: 'dsh-skydive-set-muted dsh-skydive-set-workspace-path' },
                `${text.workspaceCurrent}${workspace.path}${kind}`),
              h('span', { className: `dsh-skydive-set-badge${workspace.custom ? ' is-custom' : ''}` },
                workspace.custom ? text.workspaceCustom : text.workspaceDefault)),
            h('div', { className: 'dsh-skydive-set-workspace-controls' },
              h('button', {
                type: 'button',
                className: 'dsh-skydive-set-path',
                title: text.workspacePick,
                disabled: busy || picking || dialog !== null,
                onClick: () => { void pickDirectory() },
              }, workspace.path),
              h('div', { className: 'dsh-skydive-set-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsh-skydive-set-button dsh-skydive-set-ghost',
                  disabled: busy || picking || !workspace.custom,
                  onClick: beginDefault,
                }, text.workspaceUseDefault),
                h('button', {
                  type: 'button',
                  className: 'dsh-skydive-set-button dsh-skydive-set-primary dsh-skydive-set-pick',
                  title: text.workspacePick,
                  'aria-label': text.workspacePick,
                  disabled: busy || picking || dialog !== null,
                  onClick: () => { void pickDirectory() },
                }, picking ? text.workspacePicking : text.workspacePick))),
            error ? h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, error) : null,
            notice ? h('p', { className: 'dsh-skydive-set-muted', role: 'status' }, notice) : null),
          workspaceDialog()))
    }

    /** Inline line icons for the settings page: they inherit the surrounding colour and size. */
    function skydiveIcon(name) {
      if (name === 'skydive') {
        return h('svg', {
          viewBox: '0 0 24 24',
          width: 20,
          height: 20,
          fill: 'none',
          'aria-hidden': 'true',
          focusable: 'false',
        },
          h('circle', { cx: 12, cy: 12, r: 8.6, fill: 'currentColor', opacity: 0.12 }),
          h('circle', { cx: 12, cy: 12, r: 8.6, stroke: 'currentColor', strokeWidth: 1.5 }),
          h('ellipse', { cx: 9.3, cy: 8.3, rx: 2.5, ry: 1.45, fill: 'currentColor', opacity: 0.5, transform: 'rotate(-32 9.3 8.3)' }))
      }
      const paths = {
        shortcut: [
          'M4.5 7.5A2.5 2.5 0 0 1 7 5h10a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 17 19H7a2.5 2.5 0 0 1-2.5-2.5Z',
          'M8 10h.01',
          'M12 10h.01',
          'M16 10h.01',
          'M8 14h8',
        ],
        update: [
          'M20 12a8 8 0 1 1-2.34-5.66',
          'M20 4.5V10h-5.5',
        ],
        agent: [
          'M3.8 6.4a2 2 0 0 1 2-2h12.4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.8a2 2 0 0 1-2-2Z',
          'M9 20h6',
          'M12 16.4V20',
          'M9.5 8.1 15 11.7l-2.6.8-.9 2.6-2-7Z',
        ],
        background: [
          'M12 3.5 21 8l-9 4.5L3 8l9-4.5Z',
          'M3 11.8 12 16.3l9-4.5',
          'M3 15.6 12 20.1l9-4.5',
        ],
        frame: [
          'M6.5 3.5v14a2 2 0 0 0 2 2h12',
          'M3.5 6.5h14a2 2 0 0 1 2 2v12',
        ],
        pulse: [
          'M3.5 12h4l2.2-6.2 4.2 12.4L16.2 12h4.3',
        ],
        shield: [
          'M12 3.5 5 6.2v5.6c0 4.2 2.9 7.4 7 8.7 4.1-1.3 7-4.5 7-8.7V6.2L12 3.5Z',
          'M9 12l2.2 2.2L15.4 10',
        ],
        lock: [
          'M6 10.5h12a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18v-6A1.5 1.5 0 0 1 6 10.5Z',
          'M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5',
        ],
        folder: [
          'M3.5 7.5a2 2 0 0 1 2-2h3.2l2 2.2h7.8a2 2 0 0 1 2 2v8.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z',
          'M3.5 10.6h17',
        ],
        voice: [
          'M12 3.5a2.7 2.7 0 0 1 2.7 2.7v5.3a2.7 2.7 0 0 1-5.4 0V6.2A2.7 2.7 0 0 1 12 3.5Z',
          'M6.5 11.1v.5a5.5 5.5 0 0 0 11 0v-.5',
          'M12 17.4v3.1',
          'M9.5 20.5h5',
        ],
        command: [
          'M4.5 10.5v3',
          'M8.3 7.5v9',
          'M12 4.8v14.4',
          'M15.7 8.2v7.6',
          'M19.5 10.5v3',
        ],
        tts: [
          'M4 9.4h3.3L12 5.6v12.8L7.3 14.6H4Z',
          'M15.7 9.1a4.1 4.1 0 0 1 0 5.8',
          'M18.3 6.5a7.8 7.8 0 0 1 0 11',
        ],
        micOff: [
          'M4 4l16 16',
          'M9.4 5.1A2.6 2.6 0 0 1 14.6 7v3.7',
          'M17 9.4v2a5 5 0 0 1-1.3 3.4',
          'M7 10.9v.5a5 5 0 0 0 7.4 4.5',
          'M12 16.4v2.1',
          'M9.9 19.7h4.2',
        ],
      }
      const lines = paths[name] || paths.skydive
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 20,
        height: 20,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, lines.map((d, index) => h('path', { key: index, d })))
    }

    // Official sources and sizes. The host snapshot overrides these when it sends them.
    // Keep the URLs aligned with packages/voice/src/manifest.ts.
    const VOICE_MODEL_FALLBACKS = {
      tts: {
        sources: [
          'https://hf-mirror.com/csukuangfj/matcha-icefall-zh-baker',
          'https://hf-mirror.com/csukuangfj/matcha-icefall-en_US-ljspeech',
          'https://hf-mirror.com/k2-fsa/sherpa-onnx-models',
        ],
        bytes: 206_100_276,
      },
      asr: {
        sources: ['https://huggingface.co', 'https://hf-mirror.com'],
        bytes: 239_233_841 + 315_894 + 1_807_522,
      },
    }

    /**
     * The Skydive voice settings this page owns. A snapshot from an older host may not carry
     * `continuous`: it defaults to on, and is sent back on the next save. Fields this page
     * does not manage (the retired wake-word / Qwen fields) are carried through untouched so
     * saving never wipes a value the host still stores. The retired Qwen backend gives way to
     * the local TTS model on the next voice save.
     */
    function normalizeVoice(raw) {
      const present = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      const item = present ? raw : {}
      // A host that predates the master field kept voice on if any column was on.
      const legacyOn = item.wakeEnabled === true || item.commandEnabled === true || item.ttsEnabled === true
      return {
        ...item,
        voiceEnabled: typeof item.voiceEnabled === 'boolean' ? item.voiceEnabled : legacyOn,
        continuous: typeof item.continuous === 'boolean' ? item.continuous : true,
        commandEnabled: typeof item.commandEnabled === 'boolean' ? item.commandEnabled : true,
        ttsEnabled: typeof item.ttsEnabled === 'boolean' ? item.ttsEnabled : true,
        ttsBackend: 'local',
        ttsSpeed: typeof item.ttsSpeed === 'number' && Number.isFinite(item.ttsSpeed) ? item.ttsSpeed : 1.5,
        ttsVolume: typeof item.ttsVolume === 'number' && Number.isFinite(item.ttsVolume) ? item.ttsVolume : 1,
      }
    }

    function normalizeVoiceModel(raw, fallback) {
      const item = raw && typeof raw === 'object' ? raw : {}
      const sources = Array.isArray(item.sources) ? item.sources.filter((entry) => typeof entry === 'string' && entry !== '') : []
      return {
        present: item.present === true,
        downloading: item.downloading === true,
        progress: typeof item.progress === 'number' && Number.isFinite(item.progress) ? item.progress : 0,
        sources: sources.length > 0 ? sources : fallback.sources,
        bytes: typeof item.bytes === 'number' && item.bytes > 0 ? item.bytes : fallback.bytes,
        error: typeof item.error === 'string' ? item.error : '',
        notice: item.notice === 'present' ? 'present' : '',
        official: item.official === false ? false : item.official === true ? true : undefined,
      }
    }

    function voiceModelsFrom(snap) {
      const raw = snap && snap.voiceModels && typeof snap.voiceModels === 'object' ? snap.voiceModels : {}
      return {
        asr: normalizeVoiceModel(raw.asr, VOICE_MODEL_FALLBACKS.asr),
        tts: normalizeVoiceModel(raw.tts, VOICE_MODEL_FALLBACKS.tts),
      }
    }

    function voiceModelSizeText(text, bytes) {
      return text.voiceModelMissing.replaceAll('{size}', String(Math.round(bytes / (1024 * 1024))))
    }

    /** Long-session context policy: bounds shared with the host's context-policy route. */
    const CONTEXT_THRESHOLD_MIN = 16000
    const CONTEXT_THRESHOLD_MAX = 2000000
    const CONTEXT_THRESHOLD_DEFAULT = 100000

    /** Snapshot policy with defaults for older hosts: refresh on, 100000 tokens. */
    function contextPolicyFrom(snap) {
      const raw = snap && typeof snap === 'object' ? snap : {}
      const autoRenew = typeof raw.contextAutoRenew === 'boolean' ? raw.contextAutoRenew : true
      const threshold = typeof raw.contextTokenThreshold === 'number'
        && Number.isInteger(raw.contextTokenThreshold)
        && raw.contextTokenThreshold >= CONTEXT_THRESHOLD_MIN
        && raw.contextTokenThreshold <= CONTEXT_THRESHOLD_MAX
        ? raw.contextTokenThreshold
        : CONTEXT_THRESHOLD_DEFAULT
      return { autoRenew, threshold }
    }

    function compactQuantity(value) {
      const rounded = Math.round(value * 10) / 10
      return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
    }

    /** Compact token counts for the read-only status line: 12.3 万 in Chinese, 123k in English. */
    function formatTokensCompact(value, text) {
      if (text === zh) {
        if (value >= 10000) return `${compactQuantity(value / 10000)} 万`
        return String(Math.round(value))
      }
      if (value >= 1000000) return `${compactQuantity(value / 1000000)}M`
      if (value >= 1000) return `${compactQuantity(value / 1000)}k`
      return String(Math.round(value))
    }

    function statusTextValue(value) {
      return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
    }

    /**
     * The read-only `agentStatus` hint for the Agent group. Every clause needs its own
     * field; a missing or malformed field drops just that clause, and a status without
     * any session information (no provider/model, no effort, no token reading) renders
     * nothing at all — an empty host status still carries autoRenew/threshold. The
     * auto-renew clause uses the effective threshold when the host reports one.
     */
    function formatAgentStatusLine(text, snap) {
      const status = snap && snap.agentStatus
      if (!status || typeof status !== 'object' || Array.isArray(status)) return ''
      const parts = []
      const session = [statusTextValue(status.provider), statusTextValue(status.model)].filter(Boolean).join(' / ')
      const effort = statusTextValue(status.reasoningEffort)
      const used = typeof status.contextTokens === 'number' && Number.isFinite(status.contextTokens) && status.contextTokens >= 0
        ? status.contextTokens
        : undefined
      const windowSize = typeof status.contextWindow === 'number' && Number.isFinite(status.contextWindow) && status.contextWindow > 0
        ? status.contextWindow
        : undefined
      // Session-less status (for example the host's emptyAgentStatus, which still carries
      // autoRenew and the threshold) must not leave a lonely "auto-renew @ ..." row.
      if (session === '' && effort === '' && used === undefined) return ''
      if (session !== '') parts.push(text.agentStatusSession.replaceAll('{model}', session))
      if (effort !== '') parts.push(text.agentStatusReasoning.replaceAll('{effort}', effort))
      if (used !== undefined && windowSize !== undefined) {
        parts.push(text.agentStatusContextBoth
          .replaceAll('{used}', formatTokensCompact(used, text))
          .replaceAll('{window}', formatTokensCompact(windowSize, text)))
      } else if (used !== undefined) {
        parts.push(text.agentStatusContextUsed.replaceAll('{used}', formatTokensCompact(used, text)))
      } else if (windowSize !== undefined) {
        parts.push(text.agentStatusContextWindow.replaceAll('{window}', formatTokensCompact(windowSize, text)))
      }
      if (typeof status.autoRenew === 'boolean') {
        if (!status.autoRenew) {
          parts.push(text.agentStatusAutoRenewOff)
        } else {
          // The effective threshold is min(configured, 80% of the context window) on the host;
          // show it first, then fall back to the configured and snapshot thresholds.
          const effective = typeof status.effectiveContextThreshold === 'number' && Number.isFinite(status.effectiveContextThreshold) && status.effectiveContextThreshold > 0
            ? status.effectiveContextThreshold
            : undefined
          const configured = typeof status.contextThreshold === 'number' && Number.isFinite(status.contextThreshold) && status.contextThreshold > 0
            ? status.contextThreshold
            : undefined
          const threshold = effective ?? configured ?? contextPolicyFrom(snap).threshold
          parts.push(text.agentStatusAutoRenew.replaceAll('{threshold}', formatTokensCompact(threshold, text)))
        }
      }
      return parts.join(' · ')
    }

    /**
     * One stored value as a slider. `factor` converts display units to stored units:
     * 0.01 for the volume fraction, 1 for the rest. The caller owns the draft and the
     * save; `settled` de-duplicates the release and the blur that follows.
     * A plain node builder rather than a component: the value and its state live in the caller.
     */
    function voiceSliderNode({ label, value, spec, hint, settled, stateKey, onPreview, onCommit }) {
      const stepText = String(spec.step)
      const dot = stepText.indexOf('.')
      const stepDecimals = dot === -1 ? 0 : stepText.length - dot - 1
      const factor = spec.factor ?? 1
      const raw = Number(value)
      const stored = Number.isFinite(raw) ? raw : (spec.fallback ?? spec.min * factor)
      let display = stored / factor
      if (!Number.isFinite(display)) display = spec.min
      display = Math.min(spec.max, Math.max(spec.min, Number(display.toFixed(stepDecimals))))
      const percent = spec.max === spec.min ? 0 : ((display - spec.min) / (spec.max - spec.min)) * 100
      const shownValue = spec.format(display)
      const storedFrom = (next) => {
        const stepped = Math.round((next - spec.min) / spec.step) * spec.step + spec.min
        return Number((stepped * factor).toFixed(spec.decimals ?? 2))
      }
      const commit = (event) => {
        let next = display
        if (event && event.target && event.target.value !== undefined && event.target.value !== '') {
          const parsed = Number(event.target.value)
          if (Number.isFinite(parsed)) next = parsed
        }
        next = Math.min(spec.max, Math.max(spec.min, next))
        const nextStored = storedFrom(next)
        // A release already saved this value; the blur that follows it must not save twice.
        if (settled[stateKey] === nextStored) return
        settled[stateKey] = nextStored
        onCommit(nextStored)
      }
      return h('label', { className: 'dsh-skydive-set-voice-field' },
        h('span', { className: 'dsh-skydive-set-voice-field-head' },
          h('span', { className: 'dsh-skydive-set-voice-field-label' }, label),
          h('span', { className: 'dsh-skydive-set-voice-field-value' }, shownValue)),
        h('input', {
          type: 'range',
          className: 'dsh-skydive-set-voice-field-range',
          'aria-label': label,
          'aria-valuetext': shownValue,
          min: spec.min,
          max: spec.max,
          step: spec.step,
          value: String(display),
          style: { '--dsh-skydive-voice-fill': `${Math.max(0, Math.min(100, percent))}%` },
          onChange: (event) => {
            const next = Number(event.target.value)
            if (!Number.isFinite(next)) return
            delete settled[stateKey]
            onPreview(storedFrom(next))
          },
          onPointerUp: commit,
          onKeyUp: (event) => {
            if (!event) return
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home'
              || event.key === 'End' || event.key === 'PageUp' || event.key === 'PageDown') commit(event)
          },
          onBlur: commit,
        }),
        h('span', { className: 'dsh-skydive-set-voice-field-scale' },
          h('span', null, spec.format(spec.min)),
          h('span', null, spec.format(spec.max))),
        hint ? h('span', { className: 'dsh-skydive-set-voice-field-hint' }, hint) : null)
    }

    /**
     * The Voice group card. One master switch gates the conversation controls; the model
     * rows keep their own state (ready / missing / downloading) and downloads go through
     * the existing `/.dsh-skydive/voice/*` routes.
     */
    function VoiceCard({ text, snap, disabled, mutate }) {
      const [dialog, setDialog] = React.useState(null)
      const draftRef = React.useRef({})
      const settledRef = React.useRef({})
      const [, bump] = React.useState(0)
      const voice = normalizeVoice(snap.voice)
      const models = voiceModelsFrom(snap)

      function shown(key) {
        return Object.prototype.hasOwnProperty.call(draftRef.current, key) ? draftRef.current[key] : voice[key]
      }

      function remember(key, value) {
        draftRef.current = { ...draftRef.current, [key]: value }
        bump((count) => count + 1)
      }

      function save(patch) {
        void mutate('/.dsh-skydive/voice', { ...voice, ...draftRef.current, ...patch })
      }

      async function startDownload(kind) {
        if (models[kind].downloading) return
        setDialog(null)
        const snapshot = await mutate('/.dsh-skydive/voice/download', { kind })
        const saved = snapshot && snapshot.voiceModels && snapshot.voiceModels[kind]
        if (saved && saved.notice === 'present') setDialog({ type: 'present', kind })
      }

      function requestDownload(kind) {
        if (disabled || models[kind].downloading) return
        if (!models[kind].present) {
          setDialog({ type: 'confirm', kind })
          return
        }
        void startDownload(kind)
      }

      function cancelDownload(kind) {
        if (disabled || snap.voiceDownloadCancelAvailable !== true) return
        void mutate('/.dsh-skydive/voice/cancel', { kind })
      }

      function switchRow(title, description, checked, label, onChange) {
        return h('div', { className: 'dsh-skydive-set-row' },
          h('div', { className: 'dsh-skydive-set-row-text' },
            h('span', { className: 'dsh-skydive-set-row-title' }, title),
            h('p', null, description)),
          h('div', { className: 'dsh-skydive-set-row-control' },
            h('span', { className: 'dsh-skydive-set-row-state' }, checked ? text.on : text.off),
            h(Toggle, { checked, label, disabled, onChange })))
      }

      function sliderField(key, spec) {
        return voiceSliderNode({
          label: spec.label,
          value: shown(key),
          spec,
          hint: spec.hint,
          settled: settledRef.current,
          stateKey: key,
          onPreview: (stored) => remember(key, stored),
          onCommit: (stored) => {
            remember(key, stored)
            save({})
          },
        })
      }

      function modelRow(kind) {
        const model = models[kind]
        const percent = Math.max(0, Math.min(100, Math.round(model.progress * 100)))
        const name = kind === 'asr' ? text.voiceAsrName : text.voiceTtsName
        const description = kind === 'asr' ? text.voiceAsrDesc : text.voiceTtsDesc
        const state = model.downloading
          ? text.voiceDownloading
          : model.present
            ? text.voiceReady
            : voiceModelSizeText(text, model.bytes)
        const actions = []
        if (model.downloading) {
          if (snap.voiceDownloadCancelAvailable === true) {
            actions.push(h('button', {
              key: 'cancel',
              type: 'button',
              className: 'dsh-skydive-set-button dsh-skydive-set-model-action',
              disabled,
              onClick: () => cancelDownload(kind),
            }, text.voiceCancelDownload))
          }
        } else if (kind === 'asr' && model.official === false && !model.present) {
          // No official speech-recognition service: explain it in place instead of offering a download.
        } else if (model.present) {
          if (kind === 'tts') {
            actions.push(h('button', {
              key: 'redownload',
              type: 'button',
              className: 'dsh-skydive-set-button dsh-skydive-set-ghost dsh-skydive-set-model-action',
              disabled,
              onClick: () => requestDownload(kind),
            }, text.voiceRedownload))
          }
        } else {
          actions.push(h('button', {
            key: 'download',
            type: 'button',
            className: 'dsh-skydive-set-button dsh-skydive-set-primary dsh-skydive-set-model-action',
            disabled,
            onClick: () => requestDownload(kind),
          }, kind === 'asr' ? text.voiceDownloadAsr : text.voiceDownloadTts))
        }
        return h('div', { className: 'dsh-skydive-set-model', 'data-model': kind },
          h('div', { className: 'dsh-skydive-set-model-row' },
            h('div', { className: 'dsh-skydive-set-model-info' },
              h('span', {
                className: `dsh-skydive-set-model-dot${model.present ? ' is-ready' : ''}${model.downloading ? ' is-active' : ''}`,
                'aria-hidden': 'true',
              }),
              h('div', { className: 'dsh-skydive-set-model-text' },
                h('span', { className: 'dsh-skydive-set-model-name' }, name),
                h('span', { className: 'dsh-skydive-set-model-desc' }, description),
                h('span', { className: 'dsh-skydive-set-model-state' }, state))),
            actions.length === 0 ? null : h('div', { className: 'dsh-skydive-set-model-actions' }, ...actions)),
          model.downloading ? h('div', {
            className: 'dsh-skydive-set-voice-progress',
            role: 'progressbar',
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': percent,
            'aria-label': name,
          },
            h('div', { className: 'dsh-skydive-set-voice-progress-track' },
              h('span', { style: { width: `${percent}%` } })),
            h('p', { className: 'dsh-skydive-set-voice-progress-text' }, text.voiceProgress.replaceAll('{percent}', String(percent)))) : null,
          kind === 'asr' && model.official === false && !model.present
            ? h('p', { className: 'dsh-skydive-set-model-note' }, text.asrService)
            : null,
          model.error ? h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, model.error) : null)
      }

      function dialogNode() {
        if (dialog === null) return null
        const model = dialog.kind ? models[dialog.kind] : null
        const title = dialog.type === 'confirm'
          ? text.voiceDownloadTitle.replace('{name}', dialog.kind === 'asr' ? text.voiceAsrName : text.voiceTtsName)
          : text.voiceTitle
        return h('div', {
          className: 'dsh-skydive-set-dialog-backdrop',
          onClick: (event) => { if (event.target === event.currentTarget) setDialog(null) },
        },
          h('div', { className: 'dsh-skydive-set-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
            h('h3', null, title),
            dialog.type === 'confirm'
              ? [
                h('p', { key: 'label', className: 'dsh-skydive-set-dialog-label' }, text.voiceDownloadSource),
                ...model.sources.map((source) => h('p', { key: source, className: 'dsh-skydive-set-dialog-source' }, source)),
                h('p', { key: 'size' }, text.voiceDownloadSize.replace('{size}', String(Math.round(model.bytes / (1024 * 1024))))),
                h('div', { key: 'actions', className: 'dsh-skydive-set-dialog-actions' },
                  h('button', { type: 'button', className: 'dsh-skydive-set-button dsh-skydive-set-ghost', onClick: () => setDialog(null) }, text.voiceCancel),
                  h('button', { type: 'button', className: 'dsh-skydive-set-button dsh-skydive-set-primary', onClick: () => { void startDownload(dialog.kind) } }, text.voiceConfirm)),
              ]
              : [
                h('p', { key: 'body' }, text.voicePresent),
                h('div', { key: 'actions', className: 'dsh-skydive-set-dialog-actions' },
                  h('button', { type: 'button', className: 'dsh-skydive-set-button dsh-skydive-set-primary', onClick: () => setDialog(null) }, text.voiceOk)),
              ]))
      }

      const voiceOn = shown('voiceEnabled') === true
      const continuous = shown('continuous') === true
      const commandOn = shown('commandEnabled') === true
      const ttsOn = shown('ttsEnabled') === true

      return h('section', { className: 'dsh-skydive-set-card dsh-skydive-set-voice' },
        cardHead('voice', text.voiceTitle, voiceOn ? text.voiceDescOn : text.voiceDescOff,
          h('div', { className: 'dsh-skydive-set-head-control' },
            h('span', { className: 'dsh-skydive-set-head-state' }, voiceOn ? text.on : text.off),
            h(Toggle, {
              checked: voiceOn,
              label: text.voiceMasterToggle,
              disabled,
              onChange: (enabled) => {
                remember('voiceEnabled', enabled)
                save({ voiceEnabled: enabled })
              },
            }))),
        voiceOn
          ? h('div', { className: 'dsh-skydive-set-card-body dsh-skydive-set-voice-body' },
            snap.voiceMic === false ? h('div', { key: 'mic', className: 'dsh-skydive-set-voice-mic' },
              h('span', { className: 'dsh-skydive-set-voice-mic-icon', 'aria-hidden': 'true' }, skydiveIcon('micOff')),
              h('p', { className: 'dsh-skydive-set-voice-mic-text' }, text.voiceMicBody),
              h('button', {
                type: 'button',
                className: 'dsh-skydive-set-button dsh-skydive-set-voice-action',
                disabled,
                onClick: () => { void mutate('/.dsh-skydive/voice/mic', {}) },
              }, text.voiceMicOpen)) : null,
            h('div', { key: 'panel', className: 'dsh-skydive-set-voice-panel' },
              switchRow(text.continuousTitle, text.continuousDescription, continuous, text.continuousTitle, (enabled) => {
                remember('continuous', enabled)
                save({ continuous: enabled })
              }),
              switchRow(text.commandTitle, text.commandDescription, commandOn, text.commandTitle, (enabled) => {
                remember('commandEnabled', enabled)
                save({ commandEnabled: enabled })
              }),
              switchRow(text.ttsTitle, text.ttsDescription, ttsOn, text.ttsTitle, (enabled) => {
                remember('ttsEnabled', enabled)
                save({ ttsEnabled: enabled })
              }),
              ttsOn ? h('div', { key: 'sliders', className: 'dsh-skydive-set-voice-sliders' },
                sliderField('ttsSpeed', {
                  min: 1,
                  max: 3,
                  step: 0.1,
                  fallback: 1.5,
                  format: (value) => `${value.toFixed(1)}×`,
                  label: text.ttsSpeedLabel,
                  hint: text.ttsSpeedHint,
                }),
                sliderField('ttsVolume', {
                  min: 0,
                  max: 200,
                  step: 1,
                  factor: 0.01,
                  decimals: 2,
                  fallback: 1,
                  format: (value) => `${Math.round(value)}%`,
                  label: text.ttsVolumeLabel,
                  hint: text.ttsVolumeHint,
                })) : null),
            h('div', { key: 'models', className: 'dsh-skydive-set-voice-models' },
              h('div', { className: 'dsh-skydive-set-voice-models-head' },
                h('span', { className: 'dsh-skydive-set-row-title' }, text.voiceModelsTitle),
                h('p', null, text.voiceModelsDescription)),
              modelRow('asr'),
              modelRow('tts')))
          : h('div', { className: 'dsh-skydive-set-card-body' },
            h('p', { className: 'dsh-skydive-set-voice-off' }, text.voiceOffHint)),
        dialogNode())
    }

    /**
     * Skydive's own look and guidance settings: indicator diameter and the default
     * lifetime of guide_annotate overlays. The host validates and clamps again on save.
     */
    function SkydiveCard({ text, snap, disabled, mutate }) {
      const currentMs = Number.isFinite(snap.annotationDurationMs) ? snap.annotationDurationMs : 5000
      const [draft, setDraft] = React.useState(null)
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        setDraft(null)
        setError('')
      }, [snap.annotationDurationMs])
      const size = snap.indicatorSize === 40 || snap.indicatorSize === 48 || snap.indicatorSize === 56 ? snap.indicatorSize : 48
      const seconds = draft === null ? String(currentMs / 1000) : draft
      function saveDuration() {
        const value = Number(seconds)
        if (draft === null && value === currentMs / 1000) return
        if (!Number.isFinite(value) || value < 1 || value > 30) {
          setError(text.annotationDurationInvalid)
          return
        }
        const ms = Math.round(value * 1000)
        setError('')
        if (ms === currentMs) {
          setDraft(null)
          return
        }
        void mutate('/.dsh-skydive/annotation-duration', { durationMs: ms }).then((saved) => {
          if (saved) setDraft(null)
          else setError(text.saveError)
        })
      }
      return card({
        icon: 'skydive',
        title: text.screenTitle,
        description: text.screenDescription,
        body: h('div', { className: 'dsh-skydive-set-panel dsh-skydive-set-skydive' },
          h('div', { className: 'dsh-skydive-set-field' },
            h('span', { className: 'dsh-skydive-set-field-label' }, text.indicatorSizeLabel),
            h('div', { className: 'dsh-skydive-set-size-row', role: 'group', 'aria-label': text.indicatorSizeLabel },
              ...[40, 48, 56].map((option) => h('button', {
                key: option,
                type: 'button',
                className: `dsh-skydive-set-button dsh-skydive-set-size${size === option ? ' is-active' : ''}`,
                'aria-pressed': size === option ? 'true' : 'false',
                disabled,
                onClick: () => {
                  if (size === option) return
                  void mutate('/.dsh-skydive/indicator-size', { size: option })
                },
              }, text.indicatorSizeOption.replaceAll('{size}', String(option)))))),
          h('div', { className: 'dsh-skydive-set-field dsh-skydive-set-duration' },
            h('label', { className: 'dsh-skydive-set-field-label', htmlFor: 'dsh-skydive-annotation-duration' }, text.annotationDurationLabel),
            h('div', { className: 'dsh-skydive-set-duration-row' },
              h('input', {
                id: 'dsh-skydive-annotation-duration',
                className: 'dsh-skydive-set-input dsh-skydive-set-duration-input',
                type: 'number',
                min: 1,
                max: 30,
                step: 1,
                value: seconds,
                disabled,
                onChange: (event) => { setDraft(event.target.value); setError('') },
                onKeyDown: (event) => { if (event.key === 'Enter') saveDuration() },
              }),
              h('button', {
                type: 'button',
                className: 'dsh-skydive-set-button dsh-skydive-set-primary',
                disabled: disabled || draft === null,
                onClick: saveDuration,
              }, text.annotationDurationSave)),
            error === '' ? null : h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, error),
            h('p', { className: 'dsh-skydive-set-field-hint' }, text.annotationDurationHint)))})
    }

    /**
     * Long-session performance: automatically open a fresh conversation once the context
     * reaches the token threshold while idle, keeping the old conversation history. The
     * toggle and threshold are independent patches on `/.dsh-skydive/context-policy`;
     * the input only submits whole tokens from 16000 to 2000000.
     */
    function ContextPolicyCard({ text, snap, disabled, mutate }) {
      const policy = contextPolicyFrom(snap)
      const [draft, setDraft] = React.useState(null)
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        setDraft(null)
        setError('')
      }, [snap.contextTokenThreshold])
      const thresholdText = draft === null ? String(policy.threshold) : draft
      const thresholdDisabled = disabled || !policy.autoRenew
      function toggleAutoRenew(enabled) {
        setDraft(null)
        setError('')
        void mutate('/.dsh-skydive/context-policy', { autoRenew: enabled })
      }
      function saveThreshold() {
        if (!policy.autoRenew || draft === null) return
        const raw = String(draft).trim()
        const value = Number(raw)
        if (raw === '' || !Number.isFinite(value) || !Number.isInteger(value)
          || value < CONTEXT_THRESHOLD_MIN || value > CONTEXT_THRESHOLD_MAX) {
          setError(text.contextThresholdInvalid)
          return
        }
        setError('')
        if (value === policy.threshold) {
          setDraft(null)
          return
        }
        void mutate('/.dsh-skydive/context-policy', { tokenThreshold: value }).then((saved) => {
          if (saved) setDraft(null)
          else setError(text.saveError)
        })
      }
      return card({
        icon: 'pulse',
        title: text.contextTitle,
        description: text.contextDescription,
        control: toggleHead(text, policy.autoRenew, text.contextToggle, disabled, toggleAutoRenew),
        body: h('div', { className: 'dsh-skydive-set-panel dsh-skydive-set-context-policy' },
          h('div', { className: 'dsh-skydive-set-field dsh-skydive-set-context-threshold' },
            h('label', { className: 'dsh-skydive-set-field-label', htmlFor: 'dsh-skydive-context-threshold' }, text.contextThresholdLabel),
            h('div', { className: 'dsh-skydive-set-duration-row' },
              h('input', {
                id: 'dsh-skydive-context-threshold',
                className: 'dsh-skydive-set-input dsh-skydive-set-duration-input dsh-skydive-set-context-input',
                type: 'number',
                min: CONTEXT_THRESHOLD_MIN,
                max: CONTEXT_THRESHOLD_MAX,
                step: 1,
                value: thresholdText,
                disabled: thresholdDisabled,
                'aria-label': text.contextThresholdLabel,
                onChange: (event) => { setDraft(event.target.value); setError('') },
                onKeyDown: (event) => { if (event.key === 'Enter') saveThreshold() },
              }),
              h('button', {
                type: 'button',
                className: 'dsh-skydive-set-button dsh-skydive-set-primary dsh-skydive-set-context-apply',
                disabled: thresholdDisabled || draft === null,
                onClick: saveThreshold,
              }, text.contextThresholdSave)),
            error === '' ? null : h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, error),
            h('p', { className: 'dsh-skydive-set-field-hint' }, text.contextThresholdHint))) })
    }

    function tccCard(text, snap, disabled, mutate) {
      const name = snap.tcc.appName || ''
      const tone = (state) => state === 'granted' ? 'ok' : state === 'needsRelaunch' ? 'wait' : 'off'
      return h('section', { className: 'dsh-skydive-set-card dsh-skydive-set-tcc-card' },
        cardHead('shield', text.tccTitle, text.tccDescription),
        h('div', { className: 'dsh-skydive-set-card-body' },
          h('p', { className: 'dsh-skydive-set-tcc-hint' }, text.tccAppHint.replaceAll('{name}', name)),
          h('div', { className: 'dsh-skydive-set-perms' },
            tccRow(text.tccScreenName, text.tccScreenReason, text.tccScreenPath,
              statusText(text, snap.tcc.screen), tone(snap.tcc.screen), text.tccScreenOpen,
              disabled || snap.tcc.screen === 'granted', () => {
                void mutate('/.dsh-skydive/tcc', { right: 'screen' })
              }),
            tccRow(text.tccAccessibilityName, text.tccAccessibilityReason, text.tccAccessibilityPath,
              statusText(text, snap.tcc.accessibility), tone(snap.tcc.accessibility), text.tccAccessibilityOpen,
              disabled || snap.tcc.accessibility === 'granted', () => {
                void mutate('/.dsh-skydive/tcc', { right: 'accessibility' })
              })),
          h('p', { className: 'dsh-skydive-set-tcc-foot' }, text.tccFooter.replaceAll('{name}', name))))
    }

    function tccRow(name, reason, path, status, tone, open, disabled, onClick) {
      return h('div', { className: `dsh-skydive-set-perm is-${tone}` },
        h('div', { className: 'dsh-skydive-set-perm-main' },
          h('div', { className: 'dsh-skydive-set-perm-title' },
            h('span', { className: 'dsh-skydive-set-perm-name' }, name),
            h('span', { className: `dsh-skydive-set-perm-status is-${tone}` }, status)),
          h('p', { className: 'dsh-skydive-set-perm-reason' }, reason),
          h('p', { className: 'dsh-skydive-set-perm-path' }, path)),
        h('button', {
          type: 'button',
          className: `dsh-skydive-set-button${tone === 'ok' ? ' dsh-skydive-set-ghost' : ' dsh-skydive-set-primary'}`,
          disabled,
          onClick,
        }, open))
    }

    function accessCard(text) {
      const items = [
        [text.accessReadOnly, text.accessReadOnlyDesc],
        [text.accessWrite, text.accessWriteDesc],
        [text.accessFull, text.accessFullDesc],
      ]
      return card({
        icon: 'lock',
        title: text.accessTitle,
        description: text.accessDescription,
        body: h('div', { className: 'dsh-skydive-set-panel dsh-skydive-set-access' },
          ...items.map(([chip, description]) => h('div', { key: chip, className: 'dsh-skydive-set-access-item' },
            h('span', { className: 'dsh-skydive-set-access-chip' }, chip),
            h('p', { className: 'dsh-skydive-set-access-text' }, description)))),
      })
    }

    function privacyCard(text) {
      return card({
        icon: 'shield',
        title: text.privacyTitle,
        body: h('div', { className: 'dsh-skydive-set-panel dsh-skydive-set-privacy' },
          h('p', null, text.privacyDescription1),
          h('p', null, text.privacyDescription2),
          h('p', null, text.privacyDescription3)),
      })
    }

    function groupHead(id, title, description) {
      return h('header', { className: 'dsh-skydive-set-group-head' },
        h('h3', { className: 'dsh-skydive-set-group-title', id: `dsh-skydive-set-group-${id}` }, title),
        description ? h('p', { className: 'dsh-skydive-set-group-desc' }, description) : null)
    }

    function helperState(text, snap) {
      if (!snap.supported) return { tone: 'off', label: text.helperUnsupported }
      if (snap.ballEnabled === false) return { tone: 'off', label: text.helperDisabled }
      if (snap.helperError === 'helper-exited' || snap.helperError === 'runtime-download') return { tone: 'error', label: text.helperNotRunning }
      if (typeof snap.helperPhase === 'string' && snap.helperPhase !== '') return { tone: 'wait', label: text.helperPreparing }
      return { tone: 'ok', label: text.helperRunning }
    }

    function SkydiveSettingsSection() {
      const text = copy()
      // Re-render when the app's locale changes (<html lang>), so every copy()
      // call in this section re-evaluates against the new language.
      const [, bumpLocale] = React.useState(0)
      React.useEffect(() => {
        if (typeof MutationObserver !== 'function' || !document.documentElement) return undefined
        const observer = new MutationObserver(() => { bumpLocale((count) => count + 1) })
        observer.observe(document.documentElement, { attributeFilter: ['lang'] })
        return () => { observer.disconnect() }
      }, [])
      const [state, setState] = React.useState({
        status: 'loading',
        error: '',
        snapshot: null,
        catalog: { groups: [] },
        busy: false,
      })

      // Responses overtake each other: a focus-triggered load, a poll, and a save can all be
      // in flight. Every request takes a ticket, and a GET only lands while it is still the
      // newest request in line and no save has settled since it was sent — a stale GET can
      // neither undo a save nor be trusted for state the host changed after answering it.
      // Refs, not locals: the component body re-runs on every render, so a `let` here would
      // give the mount/poll closures and the click handlers different counters.
      const requestSeq = React.useRef(0)
      const saveSeq = React.useRef(0)
      const settledSaves = React.useRef(0)
      const openSaves = React.useRef(0)

      /** Place in line for one request, plus the save count it was sent with. */
      function takeTicket(isSave) {
        const ticket = { seq: ++requestSeq.current, saves: settledSaves.current, save: 0 }
        if (isSave) {
          openSaves.current += 1
          ticket.save = ++saveSeq.current
        }
        return ticket
      }

      /** Apply a GET response, unless a newer request started or a save settled after it. */
      function applyGet(ticket, next) {
        if (ticket.seq !== requestSeq.current || ticket.saves !== settledSaves.current) return
        setState(next)
      }

      /**
       * Settle a save: only the newest save that started writes its snapshot, and the
       * fieldset is re-enabled once no save is left in flight — even when this response
       * lost the race and was dropped.
       */
      function settleSave(ticket, next) {
        settledSaves.current += 1
        openSaves.current -= 1
        if (ticket.save === saveSeq.current) setState(next)
        if (openSaves.current <= 0) {
          openSaves.current = 0
          setState((prev) => (prev.busy ? { ...prev, busy: false } : prev))
        }
      }

      async function load() {
        const ticket = takeTicket(false)
        setState((prev) => ({ ...prev, status: prev.snapshot ? prev.status : 'loading', error: '' }))
        try {
          const [snapshot, catalog] = await Promise.all([
            request('/.dsh-skydive/settings'),
            request('/.dsh-skydive/models'),
          ])
          applyGet(ticket, { status: 'ready', error: '', snapshot, catalog: catalog || { groups: [] }, busy: false })
        } catch (error) {
          applyGet(ticket, (prev) => ({
            ...prev,
            status: 'error',
            busy: false,
            error: error instanceof Error ? error.message : String(error),
          }))
        }
      }

      React.useEffect(() => {
        void load()
        const onFocus = () => { void load() }
        window.addEventListener?.('focus', onFocus)
        return () => { window.removeEventListener?.('focus', onFocus) }
      }, [])

      // An install runs for minutes inside the host; the page polls it instead of holding a request open.
      // `installing` is polled too: the host clears it when the waited install finishes, and a
      // page that only polled `updating` would keep telling the user not to quit.
      const installing = state.snapshot?.update?.updating === true || state.snapshot?.update?.installing === true
      React.useEffect(() => {
        if (!installing) return undefined
        const timer = setInterval(() => { void refreshUpdate() }, 2000)
        return () => { clearInterval(timer) }
      }, [installing])

      // The first launch prepares the helper runtime inside the host; poll until
      // the indicator lands or the failure surfaces, so the waiting line tracks it.
      const preparing = typeof state.snapshot?.helperPhase === 'string' && state.snapshot.helperPhase !== ''
      React.useEffect(() => {
        if (!preparing) return undefined
        const timer = setInterval(() => { void refreshSettings() }, 2000)
        return () => { clearInterval(timer) }
      }, [preparing])

      // Voice model downloads report progress in the settings snapshot; poll while one runs.
      const rawModels = state.snapshot?.voiceModels || {}
      const downloadingVoice = rawModels.tts?.downloading === true || rawModels.asr?.downloading === true
      React.useEffect(() => {
        if (!downloadingVoice) return undefined
        const timer = setInterval(() => { void refreshSettings() }, 1500)
        return () => { clearInterval(timer) }
      }, [downloadingVoice])

      async function refreshSettings() {
        const ticket = takeTicket(false)
        try {
          const snapshot = await request('/.dsh-skydive/settings')
          applyGet(ticket, (prev) => prev.snapshot ? { ...prev, snapshot } : prev)
        } catch {
          // Keep the last known state; the next poll or a page reload tries again.
        }
      }

      async function refreshUpdate() {
        const ticket = takeTicket(false)
        try {
          const update = await request('/.dsh-skydive/update')
          applyGet(ticket, (prev) => prev.snapshot ? { ...prev, snapshot: { ...prev.snapshot, update } } : prev)
        } catch {
          // Keep the last known state; the next poll or a page reload tries again.
        }
      }

      async function mutate(path, body) {
        // This save outranks every GET already in flight (a poll, a focus reload), and every
        // GET sent before it settles.
        const ticket = takeTicket(true)
        setState((prev) => ({ ...prev, busy: true }))
        try {
          const snapshot = await request(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          settleSave(ticket, (prev) => ({ ...prev, status: 'ready', snapshot, busy: false, error: '' }))
          return snapshot
        } catch (error) {
          const code = error instanceof Error ? error.message : String(error)
          settleSave(ticket, (prev) => ({ ...prev, busy: false, error: code, status: 'error' }))
          return undefined
        }
      }

      if (state.status === 'error' && !state.snapshot) {
        return h('div', { className: 'dsh-skydive-set' },
          h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, `${text.error} ${state.error}`),
          h('button', { type: 'button', className: 'dsh-skydive-set-button', onClick: () => { void load() } }, text.retry))
      }
      if (!state.snapshot) return h('div', { className: 'dsh-skydive-set' }, h('p', null, text.nav))

      const snap = state.snapshot
      const disabled = !snap.supported || state.busy
      const helper = helperState(text, snap)
      const update = snap.update
      const agentStatusLine = formatAgentStatusLine(text, snap)

      return h('div', { className: 'dsh-skydive-set' },
        h('header', { className: 'dsh-skydive-set-hero' },
          h('span', { className: 'dsh-skydive-set-hero-icon', 'aria-hidden': 'true' }, skydiveIcon('skydive')),
          h('div', { className: 'dsh-skydive-set-hero-text' },
            h('h2', { className: 'dsh-skydive-set-title' }, text.nav),
            h('p', { className: 'dsh-skydive-set-intro' }, text.intro))),
        state.status === 'error' && state.error
          ? h('p', { className: 'dsh-skydive-set-error', role: 'alert' }, `${text.saveError} ${state.error}`)
          : null,
        snap.supported ? null : h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.linux),

        h('section', { className: 'dsh-skydive-set-group', 'data-group': 'general', 'aria-labelledby': 'dsh-skydive-set-group-general' },
          groupHead('general', text.groupGeneral, text.groupGeneralDesc),
          h('div', { className: 'dsh-skydive-set-group-body' },
            helperNotice(text, snap, disabled, mutate),
            h('fieldset', { className: 'dsh-skydive-set-fields', disabled },
              card({
                icon: 'skydive',
                title: text.ballTitle,
                description: text.ballDescription,
                control: toggleHead(text, snap.ballEnabled === true, text.ballTitle, disabled,
                  (enabled) => { void mutate('/.dsh-skydive/ball', { enabled }) }),
              }),
              card({
                icon: 'shortcut',
                title: text.shortcutTitle,
                description: text.shortcutDescription,
                control: h('div', { className: 'dsh-skydive-set-keys', 'aria-label': 'Ctrl+Space' },
                  h('kbd', null, 'Ctrl'),
                  h('span', { className: 'dsh-skydive-set-keys-plus', 'aria-hidden': 'true' }, '+'),
                  h('kbd', null, 'Space')),
              }),
              card({
                icon: 'skydive',
                title: text.helperTitle,
                description: text.helperDesc,
                control: h('div', { className: 'dsh-skydive-set-status' },
                  h('span', { className: `dsh-skydive-set-status-dot is-${helper.tone}`, 'aria-hidden': 'true' }),
                  h('span', { className: 'dsh-skydive-set-status-label' }, helper.label)),
              })),
            // Outside the fieldset: an update is worth offering even where the indicator itself is off.
            updateCard(text, snap, mutate))),

        h('section', { className: 'dsh-skydive-set-group', 'data-group': 'voice', 'aria-labelledby': 'dsh-skydive-set-group-voice' },
          groupHead('voice', text.groupVoice, text.groupVoiceDesc),
          h('div', { className: 'dsh-skydive-set-group-body' },
            h('fieldset', { className: 'dsh-skydive-set-fields', disabled },
              h(VoiceCard, { text, snap, disabled, mutate })))),

        h('section', { className: 'dsh-skydive-set-group', 'data-group': 'screen', 'aria-labelledby': 'dsh-skydive-set-group-screen' },
          groupHead('screen', text.groupScreen, text.groupScreenDesc),
          h('div', { className: 'dsh-skydive-set-group-body' },
            h('fieldset', { className: 'dsh-skydive-set-fields', disabled },
              // The old hand-drawn Skydive border switch was removed: the official
              // dsh-cua-animations border + virtual pointer are controlled by the
              // official Computer Use preferences instead of a Skydive-only setting.
              h(SkydiveCard, { text, snap, disabled, mutate }),
              h(ContextPolicyCard, { text, snap, disabled, mutate })))),

        h('section', { className: 'dsh-skydive-set-group', 'data-group': 'agent', 'aria-labelledby': 'dsh-skydive-set-group-agent' },
          groupHead('agent', text.groupAgent, text.groupAgentDesc),
          h('div', { className: 'dsh-skydive-set-group-body' },
            h('fieldset', { className: 'dsh-skydive-set-fields', disabled },
              card({
                icon: 'agent',
                title: text.overlayTitle,
                description: text.overlayDescription,
                body: h('div', { className: 'dsh-skydive-set-agent-overlay' },
                  h('div', { className: 'dsh-skydive-set-panel' }, h(ModelPicker, {
                    label: text.overlayTitle,
                    catalog: state.catalog,
                    current: snap.overlay,
                    disabled,
                    onSelect: (selection) => { void mutate('/.dsh-skydive/overlay-model', selection) },
                  })),
                  agentStatusLine === '' ? null : h('div', { className: 'dsh-skydive-set-agent-status', role: 'status' },
                    h('span', { className: 'dsh-skydive-set-agent-status-dot', 'aria-hidden': 'true' }),
                    h('p', { className: 'dsh-skydive-set-agent-status-line' }, agentStatusLine)),
                  h('p', { className: 'dsh-skydive-set-field-hint dsh-skydive-set-agent-hint' }, text.agentPerfHint)),
              }),
              card({
                icon: 'background',
                title: text.backgroundTitle,
                description: text.backgroundDescription,
                body: h('div', { className: 'dsh-skydive-set-panel' }, h(ModelPicker, {
                  label: text.backgroundTitle,
                  catalog: state.catalog,
                  current: snap.background,
                  disabled,
                  onSelect: (selection) => { void mutate('/.dsh-skydive/background-model', selection) },
                })),
              })),
            h(WorkspaceCard, { text, snap, refreshSettings }))),

        h('section', { className: 'dsh-skydive-set-group', 'data-group': 'privacy', 'aria-labelledby': 'dsh-skydive-set-group-privacy' },
          groupHead('privacy', text.groupPrivacy, text.groupPrivacyDesc),
          h('div', { className: 'dsh-skydive-set-group-body' },
            snap.permissionFallback === true
              ? h('p', { className: 'dsh-skydive-set-banner', role: 'status' }, text.permissionFallback)
              : null,
            h('fieldset', { className: 'dsh-skydive-set-fields', disabled },
              snap.tcc && snap.tcc.applicable ? tccCard(text, snap, disabled, mutate) : null,
              accessCard(text),
              privacyCard(text)))))
    }

    const style = `
/* Skydive settings: grouped, quiet rows on the host's theme tokens. Every colour derives
   from currentColor or a DSH alias, so dark and light themes share one stylesheet. */
.dsh-skydive-set {
  --dsh-skydive-accent: var(--dsw-alias-button-info-fill, #4d6bfe);
  --dsh-skydive-line: color-mix(in srgb, currentColor 9%, transparent);
  --dsh-skydive-line-soft: color-mix(in srgb, currentColor 7.5%, transparent);
  --dsh-skydive-panel: color-mix(in srgb, currentColor 2.4%, transparent);
  display: flex; flex-direction: column; gap: 20px; max-width: 720px; color: inherit;
}
.dsh-skydive-set p { margin: 0; color: color-mix(in srgb, currentColor 68%, transparent); font-size: 13px; line-height: 1.5; }
.dsh-skydive-set h2, .dsh-skydive-set h3, .dsh-skydive-set h4, .dsh-skydive-set h5 { margin: 0; }

/* Page header */
.dsh-skydive-set-hero { display: flex; align-items: center; gap: 14px; padding: 2px 0 0; }
.dsh-skydive-set-hero-icon {
  flex: none; width: 48px; height: 48px; border-radius: 15px;
  display: flex; align-items: center; justify-content: center; color: var(--dsh-skydive-accent);
  background: linear-gradient(145deg, color-mix(in srgb, var(--dsh-skydive-accent) 16%, transparent), color-mix(in srgb, var(--dsh-skydive-accent) 7%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dsh-skydive-accent) 14%, transparent);
}
.dsh-skydive-set-hero-icon svg { width: 26px; height: 26px; }
.dsh-skydive-set-hero-text { min-width: 0; }
.dsh-skydive-set .dsh-skydive-set-title { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; line-height: 1.25; }
.dsh-skydive-set .dsh-skydive-set-intro { margin: 3px 0 0; font-size: 13px; line-height: 1.5; color: color-mix(in srgb, currentColor 62%, transparent); }

/* Groups */
.dsh-skydive-set-group { display: flex; flex-direction: column; gap: 10px; }
.dsh-skydive-set-group-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; padding: 2px 2px 0; }
.dsh-skydive-set .dsh-skydive-set-group-title { margin: 0; font-size: 13px; font-weight: 650; letter-spacing: 0.02em; line-height: 1.4; color: color-mix(in srgb, currentColor 88%, transparent); }
.dsh-skydive-set .dsh-skydive-set-group-title::before {
  content: ''; display: inline-block; width: 3px; height: 11px; margin-right: 7px; border-radius: 2px;
  background: var(--dsh-skydive-accent); vertical-align: -1px;
}
.dsh-skydive-set .dsh-skydive-set-group-desc { margin: 0; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 52%, transparent); }
.dsh-skydive-set-group-body { display: flex; flex-direction: column; gap: 10px; }
.dsh-skydive-set-fields { border: 0; margin: 0; padding: 0; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.dsh-skydive-set-fields:disabled { opacity: 0.55; }

/* Cards */
.dsh-skydive-set-card { border: 1px solid var(--dsh-skydive-line); border-radius: 14px; padding: 16px 16px 17px; }
.dsh-skydive-set-head { display: flex; align-items: flex-start; gap: 12px; }
.dsh-skydive-set-head-icon {
  flex: none; width: 38px; height: 38px; border-radius: 12px;
  display: flex; align-items: center; justify-content: center;
  color: var(--dsh-skydive-accent); background: color-mix(in srgb, var(--dsh-skydive-accent) 11%, transparent);
}
.dsh-skydive-set-head-icon svg { width: 20px; height: 20px; }
.dsh-skydive-set-head-text { flex: 1; min-width: 0; padding-top: 1px; }
.dsh-skydive-set .dsh-skydive-set-head-text h4 { font-size: 15px; font-weight: 600; line-height: 1.35; color: inherit; }
.dsh-skydive-set .dsh-skydive-set-head-text p { margin-top: 3px; font-size: 12.5px; line-height: 1.5; color: color-mix(in srgb, currentColor 62%, transparent); }
.dsh-skydive-set-head-control { flex: none; display: flex; align-items: center; gap: 9px; margin-left: auto; padding-top: 2px; }
.dsh-skydive-set-head-control .dsh-skydive-set-ghost { border-color: color-mix(in srgb, currentColor 18%, transparent); color: color-mix(in srgb, currentColor 78%, transparent); }
.dsh-skydive-set-head-state { font-size: 11px; line-height: 1.6; color: color-mix(in srgb, currentColor 55%, transparent); white-space: nowrap; }
.dsh-skydive-set-card-body { margin-top: 14px; }
.dsh-skydive-set-card > .dsh-skydive-set-banner { margin-top: 10px; }

/* Panels and rows */
.dsh-skydive-set-panel { border: 1px solid var(--dsh-skydive-line-soft); border-radius: 12px; padding: 13px 14px; background: var(--dsh-skydive-panel); }
.dsh-skydive-set-panel + .dsh-skydive-set-panel { margin-top: 10px; }
.dsh-skydive-set-panel-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.dsh-skydive-set-panel-text { min-width: 0; }
.dsh-skydive-set .dsh-skydive-set-panel-text h5 { font-size: 13.5px; font-weight: 600; color: inherit; }
.dsh-skydive-set .dsh-skydive-set-panel-text p { margin-top: 3px; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 58%, transparent); }
.dsh-skydive-set-panel-switch { flex: none; display: flex; align-items: center; gap: 8px; }
.dsh-skydive-set-panel-state { font-size: 11px; line-height: 1.6; color: color-mix(in srgb, currentColor 55%, transparent); white-space: nowrap; }
.dsh-skydive-set-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.dsh-skydive-set-row + .dsh-skydive-set-row { margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--dsh-skydive-line-soft); }
.dsh-skydive-set-row-text { min-width: 0; }
.dsh-skydive-set-row-title { display: block; font-size: 13.5px; font-weight: 600; line-height: 1.4; color: inherit; }
.dsh-skydive-set .dsh-skydive-set-row-text p { margin-top: 3px; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 58%, transparent); }
.dsh-skydive-set-row-control { flex: none; display: flex; align-items: center; gap: 9px; padding-left: 8px; }
.dsh-skydive-set-row-state { font-size: 11px; line-height: 1.6; color: color-mix(in srgb, currentColor 55%, transparent); white-space: nowrap; }

/* Fields and inputs */
.dsh-skydive-set-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 12px; }
.dsh-skydive-set-field-label { font-size: 12.5px; font-weight: 500; line-height: 1.4; color: color-mix(in srgb, currentColor 84%, transparent); }
.dsh-skydive-set-input {
  box-sizing: border-box; width: 100%; min-width: 0;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 9px;
  background: color-mix(in srgb, currentColor 2.5%, transparent); color: inherit;
  font: inherit; font-size: 12.5px; line-height: 1.45; padding: 7px 10px;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.dsh-skydive-set-input:focus { outline: none; border-color: var(--dsh-skydive-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsh-skydive-accent) 15%, transparent); }
.dsh-skydive-set-select-wrap { position: relative; display: block; min-width: 0; }
.dsh-skydive-set-select-wrap::after {
  content: ''; position: absolute; right: 13px; top: 50%; width: 6px; height: 6px;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor;
  transform: translateY(-70%) rotate(45deg); opacity: 0.5; pointer-events: none;
}
.dsh-skydive-set select.dsh-skydive-set-input { appearance: none; -webkit-appearance: none; padding-right: 30px; cursor: pointer; }
.dsh-skydive-set-model-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; align-items: start; }

/* Buttons */
.dsh-skydive-set-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  background: color-mix(in srgb, currentColor 2%, transparent); color: inherit;
  border-radius: 8px; padding: 7px 12px; font: inherit; font-size: 12.5px; font-weight: 500;
  line-height: 1.2; white-space: nowrap; cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, transform 120ms ease;
}
.dsh-skydive-set-button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 6%, transparent); border-color: color-mix(in srgb, currentColor 26%, transparent); }
.dsh-skydive-set-button:active:not(:disabled) { transform: translateY(0.5px); }
.dsh-skydive-set-button:focus-visible { outline: 2px solid var(--dsh-skydive-accent); outline-offset: 2px; }
.dsh-skydive-set-button:disabled { opacity: 0.5; cursor: default; }
.dsh-skydive-set-ghost { border-color: transparent; background: transparent; }
.dsh-skydive-set-ghost:hover:not(:disabled) { background: color-mix(in srgb, currentColor 4%, transparent); border-color: color-mix(in srgb, currentColor 14%, transparent); }
.dsh-skydive-set-primary { background: var(--dsh-skydive-accent); border-color: transparent; color: var(--dsw-alias-label-primary-inverted, #fff); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
.dsh-skydive-set-primary:hover:not(:disabled) { background: var(--dsh-skydive-accent); filter: brightness(1.06); border-color: transparent; }

/* General rows */
.dsh-skydive-set-keys { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: color-mix(in srgb, currentColor 60%, transparent); }
.dsh-skydive-set-keys kbd {
  display: inline-flex; align-items: center; justify-content: center; min-width: 22px; padding: 3px 7px;
  border-radius: 6px; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-bottom-width: 2px;
  background: color-mix(in srgb, currentColor 3%, transparent);
  font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11.5px; font-weight: 600;
  color: color-mix(in srgb, currentColor 82%, transparent); white-space: nowrap;
}
.dsh-skydive-set-status { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 68%, transparent); white-space: nowrap; }
.dsh-skydive-set-status-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: color-mix(in srgb, currentColor 28%, transparent); }
.dsh-skydive-set-status-dot.is-ok { background: #12b76a; box-shadow: 0 0 0 3px color-mix(in srgb, #12b76a 14%, transparent); }
.dsh-skydive-set-status-dot.is-wait { background: var(--dsh-skydive-accent); animation: dsh-skydive-set-voice-pulse 1.4s ease-in-out infinite; }
.dsh-skydive-set-status-dot.is-error { background: var(--dsw-alias-state-error-primary, #d92d20); }

/* Skydive indicator and guidance */
.dsh-skydive-set-skydive { display: flex; flex-direction: column; gap: 14px; }
.dsh-skydive-set-size-row { display: flex; gap: 8px; flex-wrap: wrap; }
.dsh-skydive-set-size.is-active { background: var(--dsh-skydive-accent); border-color: transparent; color: var(--dsw-alias-label-primary-inverted, #fff); }
.dsh-skydive-set-size.is-active:hover:not(:disabled) { background: var(--dsh-skydive-accent); filter: brightness(1.06); border-color: transparent; }
.dsh-skydive-set-duration-row { display: flex; gap: 8px; align-items: center; }
.dsh-skydive-set-duration-input { width: 96px; }
.dsh-skydive-set-context-input { width: 128px; }
.dsh-skydive-set-agent-status { display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; padding: 9px 11px; border: 1px solid var(--dsh-skydive-line-soft); border-radius: 10px; background: var(--dsh-skydive-panel); }
.dsh-skydive-set-agent-status-dot { flex: none; width: 7px; height: 7px; margin-top: 6px; border-radius: 50%; background: #12b76a; box-shadow: 0 0 0 3px color-mix(in srgb, #12b76a 14%, transparent); }
.dsh-skydive-set .dsh-skydive-set-agent-status-line { margin: 0; font-size: 12px; line-height: 1.55; color: color-mix(in srgb, currentColor 72%, transparent); overflow-wrap: anywhere; }
.dsh-skydive-set .dsh-skydive-set-agent-hint { margin-top: 9px; }
.dsh-skydive-set-field-hint { margin: 0; font-size: 11.5px; line-height: 1.5; color: color-mix(in srgb, currentColor 55%, transparent); }

/* Switch */
.dsh-skydive-set-switch {
  width: 40px; height: 24px; border-radius: 999px; border: 0; padding: 0; flex: none;
  background: color-mix(in srgb, currentColor 18%, transparent); position: relative;
  cursor: pointer; transition: background 160ms ease;
}
.dsh-skydive-set-switch:hover:not(:disabled) { background: color-mix(in srgb, currentColor 26%, transparent); }
.dsh-skydive-set-switch::after {
  content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px;
  border-radius: 50%; background: var(--dsw-static-neutral-bluish-00, #fff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); transition: transform 140ms ease;
}
.dsh-skydive-set-switch.is-on { background: var(--dsh-skydive-accent); }
.dsh-skydive-set-switch.is-on:hover:not(:disabled) { background: var(--dsh-skydive-accent); filter: brightness(1.05); }
.dsh-skydive-set-switch.is-on::after { transform: translateX(16px); }
.dsh-skydive-set-switch:focus-visible { outline: 2px solid var(--dsh-skydive-accent); outline-offset: 2px; }
.dsh-skydive-set-switch:disabled { opacity: 0.55; cursor: default; }

/* Voice */
.dsh-skydive-set-voice-panel, .dsh-skydive-set-voice-models { padding: 14px 15px; border: 1px solid var(--dsh-skydive-line-soft); border-radius: 12px; background: var(--dsh-skydive-panel); }
.dsh-skydive-set-voice-models { margin-top: 12px; }
.dsh-skydive-set-voice-sliders { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px 20px; align-items: start; margin-top: 13px; padding-top: 13px; border-top: 1px dashed var(--dsh-skydive-line-soft); }
.dsh-skydive-set-voice-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 12px; }
.dsh-skydive-set-voice-field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.dsh-skydive-set-voice-field-label { font-size: 12.5px; font-weight: 500; color: color-mix(in srgb, currentColor 84%, transparent); }
.dsh-skydive-set-voice-field-value { flex: none; font-size: 11.5px; font-weight: 600; line-height: 1.4; padding: 1px 8px; border-radius: 999px; color: var(--dsh-skydive-accent); background: color-mix(in srgb, var(--dsh-skydive-accent) 10%, transparent); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dsh-skydive-set-voice-field-scale { display: flex; justify-content: space-between; gap: 8px; font-size: 10.5px; line-height: 1.2; color: color-mix(in srgb, currentColor 52%, transparent); font-variant-numeric: tabular-nums; }
.dsh-skydive-set-voice-field-hint { font-size: 11px; line-height: 1.5; color: color-mix(in srgb, currentColor 56%, transparent); }
.dsh-skydive-set-voice-field-range { -webkit-appearance: none; appearance: none; width: 100%; height: 20px; margin: 0; padding: 0; background: transparent; cursor: pointer; }
.dsh-skydive-set-voice-field-range::-webkit-slider-runnable-track { height: 5px; border-radius: 999px; background: linear-gradient(90deg, var(--dsh-skydive-accent) 0 var(--dsh-skydive-voice-fill, 0%), color-mix(in srgb, currentColor 13%, transparent) var(--dsh-skydive-voice-fill, 0%) 100%); }
.dsh-skydive-set-voice-field-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; margin-top: -5.5px; border-radius: 50%; border: 2px solid var(--dsh-skydive-accent); background: var(--dsw-alias-bg-overlay, #fff); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.22); transition: transform 120ms ease, box-shadow 120ms ease; }
.dsh-skydive-set-voice-field-range:hover::-webkit-slider-thumb { transform: scale(1.08); }
.dsh-skydive-set-voice-field-range:focus { outline: none; }
.dsh-skydive-set-voice-field-range:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsh-skydive-accent) 20%, transparent); }
.dsh-skydive-set-voice-field-range::-moz-range-track { height: 5px; border-radius: 999px; background: color-mix(in srgb, currentColor 13%, transparent); }
.dsh-skydive-set-voice-field-range::-moz-range-progress { height: 5px; border-radius: 999px; background: var(--dsh-skydive-accent); }
.dsh-skydive-set-voice-field-range::-moz-range-thumb { width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--dsh-skydive-accent); background: var(--dsw-alias-bg-overlay, #fff); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.22); }
.dsh-skydive-set .dsh-skydive-set-voice-off { padding: 10px 12px; border: 1px dashed var(--dsh-skydive-line); border-radius: 10px; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 56%, transparent); }
.dsh-skydive-set-voice-models-head { padding-bottom: 2px; }
.dsh-skydive-set .dsh-skydive-set-voice-models-head p { margin-top: 2px; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 58%, transparent); }
.dsh-skydive-set-model { margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--dsh-skydive-line-soft); }
.dsh-skydive-set-model-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.dsh-skydive-set-model-info { display: flex; align-items: flex-start; gap: 9px; min-width: 0; }
.dsh-skydive-set-model-dot { flex: none; width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: color-mix(in srgb, currentColor 28%, transparent); }
.dsh-skydive-set-model-dot.is-ready { background: #12b76a; box-shadow: 0 0 0 3px color-mix(in srgb, #12b76a 16%, transparent); }
.dsh-skydive-set-model-dot.is-active { background: var(--dsh-skydive-accent); animation: dsh-skydive-set-voice-pulse 1.4s ease-in-out infinite; }
@keyframes dsh-skydive-set-voice-pulse { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsh-skydive-accent) 32%, transparent); } 50% { box-shadow: 0 0 0 5px transparent; } }
.dsh-skydive-set-model-text { display: flex; flex-wrap: wrap; align-items: baseline; gap: 1px 8px; min-width: 0; }
.dsh-skydive-set-model-name { font-size: 12.5px; font-weight: 600; }
.dsh-skydive-set-model-desc { font-size: 11.5px; color: color-mix(in srgb, currentColor 52%, transparent); }
.dsh-skydive-set-model-state { font-size: 11.5px; color: color-mix(in srgb, currentColor 62%, transparent); }
.dsh-skydive-set-model-actions { flex: none; display: flex; align-items: center; gap: 6px; }
.dsh-skydive-set .dsh-skydive-set-voice-action { flex: none; padding: 6px 11px; border-radius: 8px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.dsh-skydive-set .dsh-skydive-set-model-action { flex: none; padding: 6px 11px; border-radius: 8px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.dsh-skydive-set .dsh-skydive-set-model-action.dsh-skydive-set-ghost { border-color: color-mix(in srgb, currentColor 18%, transparent); color: color-mix(in srgb, currentColor 78%, transparent); }
.dsh-skydive-set-voice-progress { margin-top: 10px; }
.dsh-skydive-set-voice-progress-track { height: 5px; border-radius: 999px; background: color-mix(in srgb, currentColor 12%, transparent); overflow: hidden; }
.dsh-skydive-set-voice-progress-track > span { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, color-mix(in srgb, var(--dsh-skydive-accent) 65%, #fff), var(--dsh-skydive-accent)); transition: width 240ms ease; }
.dsh-skydive-set .dsh-skydive-set-voice-progress-text { margin: 5px 0 0; font-size: 11px; color: color-mix(in srgb, currentColor 55%, transparent); }
.dsh-skydive-set .dsh-skydive-set-model-note { margin-top: 8px; font-size: 11.5px; line-height: 1.5; color: color-mix(in srgb, currentColor 58%, transparent); }
.dsh-skydive-set-voice-mic { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; padding: 10px 12px; border-radius: 11px; border: 1px solid color-mix(in srgb, #d97706 22%, transparent); background: color-mix(in srgb, #d97706 8%, transparent); }
.dsh-skydive-set-voice-mic-icon { flex: none; display: flex; color: var(--dsw-alias-state-warning-primary, #b45309); }
.dsh-skydive-set .dsh-skydive-set-voice-mic-text { flex: 1; min-width: 0; margin: 0; font-size: 12px; line-height: 1.45; color: inherit; }

/* Width, errors, notices */
.dsh-skydive-set-banner { color: color-mix(in srgb, currentColor 62%, transparent); }
.dsh-skydive-set-card > .dsh-skydive-set-banner { display: flex; align-items: center; gap: 7px; font-size: 12px; line-height: 1.5; }
.dsh-skydive-set > .dsh-skydive-set-banner { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border: 1px solid color-mix(in srgb, currentColor 10%, transparent); border-radius: 10px; background: color-mix(in srgb, currentColor 2.5%, transparent); font-size: 12.5px; }
.dsh-skydive-set > .dsh-skydive-set-banner::before { content: ''; flex: none; width: 6px; height: 6px; margin-top: 6px; border-radius: 50%; background: color-mix(in srgb, currentColor 38%, transparent); }
.dsh-skydive-set-card > .dsh-skydive-set-banner::before { content: ''; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--dsh-skydive-accent); }
.dsh-skydive-set-error { margin-top: 8px; color: var(--dsw-alias-state-error-primary, #d92d20); }
.dsh-skydive-set > .dsh-skydive-set-error { margin-top: 0; }
.dsh-skydive-set p.dsh-skydive-set-error { margin-top: 8px; color: var(--dsw-alias-state-error-primary, #d92d20); }
.dsh-skydive-set-muted { color: color-mix(in srgb, currentColor 58%, transparent); }
.dsh-skydive-set-update-builds { margin-top: 10px; }
.dsh-skydive-set-notice { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; border-radius: 14px; border: 1px solid transparent; }
.dsh-skydive-set-notice.is-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 40%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 8%, transparent); }
.dsh-skydive-set-notice.is-wait { border-color: color-mix(in srgb, var(--dsh-skydive-accent) 35%, transparent); background: color-mix(in srgb, var(--dsh-skydive-accent) 7%, transparent); }
.dsh-skydive-set-notice-mark { flex: none; width: 23px; height: 23px; margin-top: -1px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 700; line-height: 1; }
.dsh-skydive-set-notice.is-error .dsh-skydive-set-notice-mark { background: var(--dsw-alias-state-error-primary, #d92d20); color: var(--dsw-static-neutral-bluish-00, #fff); }
.dsh-skydive-set-notice.is-wait .dsh-skydive-set-notice-mark { border: 2px solid color-mix(in srgb, var(--dsh-skydive-accent) 28%, transparent); border-top-color: var(--dsh-skydive-accent); animation: dsh-skydive-set-spin 0.9s linear infinite; }
@keyframes dsh-skydive-set-spin { to { transform: rotate(360deg); } }
.dsh-skydive-set-notice-main { flex: 1; min-width: 0; }
.dsh-skydive-set .dsh-skydive-set-notice-title { margin: 0; font-size: 14px; font-weight: 600; color: inherit; }
.dsh-skydive-set-notice.is-error .dsh-skydive-set-notice-title { color: var(--dsw-alias-state-error-primary, #d92d20); }
.dsh-skydive-set p.dsh-skydive-set-notice-body { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: color-mix(in srgb, currentColor 72%, transparent); }
.dsh-skydive-set .dsh-skydive-set-notice-action { flex: none; margin-left: auto; align-self: center; border: 0; border-radius: 8px; padding: 8px 14px; font: inherit; font-size: 12.5px; font-weight: 600; white-space: nowrap; cursor: pointer; background: var(--dsh-skydive-accent); color: var(--dsw-alias-label-primary-inverted, #fff); }
.dsh-skydive-set .dsh-skydive-set-notice-action:hover:enabled { filter: brightness(1.08); }
.dsh-skydive-set .dsh-skydive-set-notice-action:disabled { opacity: 0.5; cursor: default; }
.dsh-skydive-set .dsh-skydive-set-notice-action:focus-visible { outline: 2px solid var(--dsh-skydive-accent); outline-offset: 2px; }

/* Permissions and privacy */
.dsh-skydive-set .dsh-skydive-set-tcc-hint { font-size: 12.5px; color: color-mix(in srgb, currentColor 62%, transparent); }
.dsh-skydive-set-perms { margin-top: 10px; display: flex; flex-direction: column; border: 1px solid var(--dsh-skydive-line-soft); border-radius: 12px; background: var(--dsh-skydive-panel); overflow: hidden; }
.dsh-skydive-set-perm { display: flex; align-items: center; gap: 14px; padding: 12px 14px; }
.dsh-skydive-set-perm + .dsh-skydive-set-perm { border-top: 1px dashed color-mix(in srgb, currentColor 10%, transparent); }
.dsh-skydive-set-perm-main { flex: 1; min-width: 0; }
.dsh-skydive-set-perm-title { display: flex; align-items: center; gap: 8px; }
.dsh-skydive-set-perm-name { font-size: 13.5px; font-weight: 600; color: inherit; }
.dsh-skydive-set-perm-status { flex: none; font-size: 10.5px; font-weight: 600; line-height: 1.6; padding: 1px 8px; border-radius: 999px; }
.dsh-skydive-set-perm-status.is-ok { color: var(--dsw-alias-state-success-primary, #12b76a); background: color-mix(in srgb, #12b76a 13%, transparent); }
.dsh-skydive-set-perm-status.is-off { color: var(--dsw-alias-state-warn-primary, #b45309); background: color-mix(in srgb, #d97706 12%, transparent); }
.dsh-skydive-set-perm-status.is-wait { color: var(--dsh-skydive-accent); background: color-mix(in srgb, var(--dsh-skydive-accent) 11%, transparent); }
.dsh-skydive-set .dsh-skydive-set-perm-reason { margin-top: 2px; font-size: 12px; line-height: 1.45; color: color-mix(in srgb, currentColor 60%, transparent); }
.dsh-skydive-set .dsh-skydive-set-perm-path { margin-top: 2px; font-size: 11px; line-height: 1.45; color: color-mix(in srgb, currentColor 46%, transparent); }
.dsh-skydive-set-perm .dsh-skydive-set-button { flex: none; }
.dsh-skydive-set .dsh-skydive-set-tcc-foot { margin-top: 10px; font-size: 11.5px; line-height: 1.55; color: color-mix(in srgb, currentColor 52%, transparent); }
.dsh-skydive-set-access { display: flex; flex-direction: column; gap: 10px; }
.dsh-skydive-set-access-item { display: flex; align-items: baseline; gap: 10px; }
.dsh-skydive-set-access-chip { flex: none; min-width: 78px; text-align: center; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; color: var(--dsh-skydive-accent); background: color-mix(in srgb, var(--dsh-skydive-accent) 10%, transparent); }
.dsh-skydive-set .dsh-skydive-set-access-text { flex: 1; min-width: 0; font-size: 12px; line-height: 1.5; color: color-mix(in srgb, currentColor 62%, transparent); }
.dsh-skydive-set-privacy p { font-size: 12px; line-height: 1.6; color: color-mix(in srgb, currentColor 64%, transparent); }
.dsh-skydive-set-privacy p + p { margin-top: 8px; }

/* Workspace */
.dsh-skydive-set-workspace-top { display: flex; align-items: center; gap: 10px; }
.dsh-skydive-set .dsh-skydive-set-workspace-path { flex: 1; min-width: 0; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; color: color-mix(in srgb, currentColor 60%, transparent); }
.dsh-skydive-set-badge { flex: none; font-size: 10.5px; font-weight: 600; line-height: 1.6; padding: 1px 8px; border-radius: 999px; color: color-mix(in srgb, currentColor 58%, transparent); background: color-mix(in srgb, currentColor 7%, transparent); }
.dsh-skydive-set-badge.is-custom { color: var(--dsh-skydive-accent); background: color-mix(in srgb, var(--dsh-skydive-accent) 10%, transparent); }
.dsh-skydive-set-workspace-controls { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.dsh-skydive-set-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.dsh-skydive-set-workspace-controls .dsh-skydive-set-actions { margin-left: 0; }
.dsh-skydive-set-path {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  text-align: start; cursor: pointer; border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  background: color-mix(in srgb, currentColor 2%, transparent); color: inherit; border-radius: 8px;
  padding: 7px 10px; font: inherit; font-size: 12px;
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  transition: border-color 120ms ease;
}
.dsh-skydive-set-path:hover:not(:disabled) { border-color: color-mix(in srgb, var(--dsh-skydive-accent) 45%, transparent); }
.dsh-skydive-set-path:focus-visible { outline: 2px solid var(--dsh-skydive-accent); outline-offset: 2px; }
.dsh-skydive-set-path:disabled { opacity: 0.6; cursor: default; }
.dsh-skydive-set-pick { flex: none; }

/* Dialogs */
.dsh-skydive-set-dialog-backdrop { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.32)); backdrop-filter: blur(2px); }
.dsh-skydive-set-dialog {
  width: min(480px, 100%); max-height: min(72vh, 600px); overflow: auto;
  border: 1px solid var(--dsh-skydive-line-soft); border-radius: 16px; padding: 22px 22px 20px;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-3, #fff));
  box-shadow: 0 24px 80px var(--dsw-alias-bg-mask-3, rgba(0, 0, 0, 0.28));
}
.dsh-skydive-set-dialog h3 { margin: 0 0 10px; font-size: 16px; font-weight: 600; }
.dsh-skydive-set-dialog p { margin: 8px 0; font-size: 13px; line-height: 1.55; color: color-mix(in srgb, currentColor 68%, transparent); overflow-wrap: anywhere; }
.dsh-skydive-set-dialog .dsh-skydive-set-muted { color: color-mix(in srgb, currentColor 52%, transparent); }
.dsh-skydive-set-dialog-label { font-weight: 600; }
.dsh-skydive-set-dialog-source { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11.5px; }
.dsh-skydive-set-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }

@media (max-width: 620px) {
  .dsh-skydive-set-head { flex-wrap: wrap; }
  .dsh-skydive-set-head-control { margin-left: 0; padding-left: 50px; }
  .dsh-skydive-set-head-state { display: none; }
  .dsh-skydive-set-row { flex-wrap: wrap; }
  .dsh-skydive-set-row-control { padding-left: 0; }
  .dsh-skydive-set-model-row { flex-wrap: wrap; }
  .dsh-skydive-set-model-fields { grid-template-columns: 1fr; }
  .dsh-skydive-set-workspace-controls { flex-wrap: wrap; }
  .dsh-skydive-set-path { flex-basis: 100%; }
  .dsh-skydive-set-workspace-controls .dsh-skydive-set-actions { width: 100%; justify-content: flex-end; }
  .dsh-skydive-set-perm { flex-wrap: wrap; }
}
`

    /** Settings-section id this page registers; the ball's menu rows name it. */
    const SECTION_ID = 'skydive'
    const SECTION_IDS = [SECTION_ID]

    const inject = ['slots']

    function apply(ctx) {
      ctx.inject(['sessions', 'layout'], () => ctx.effect(() => {
        const list = ctx.get('sessions').list
        const panel = ctx.get('layout').panelInfo
        const tab = globalThis.crypto.randomUUID()
        let focusedAt = 0
        let sequence = 0
        let selected
        let pending
        let hidden = false

        function publish(sessionId, closed = false) {
          if (!focusedAt) return
          void request('/.dsh-skydive/voice-session', {
            method: 'POST',
            keepalive: true,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tab, focusedAt, sequence: ++sequence, sessionId, closed }),
          }).catch(() => {})
        }

        function currentSession() {
          if (panel.getSnapshot().activePanelId !== null) return null
          const active = Object.values(list.getSnapshot().byId)
            .filter(row => (row.retainedBy.mainView ?? 0) > 0)
          const [row] = active
          return active.length === 1 && row.origin !== 'subagent' ? row.id : null
        }

        function update(force = false) {
          if (hidden || document.visibilityState !== 'visible') return
          const next = currentSession()
          if (force || next !== selected) {
            selected = next
            publish(next)
          }
        }

        function schedule() {
          clearTimeout(pending)
          pending = setTimeout(update, 0)
        }

        function focus() {
          if (hidden || document.visibilityState !== 'visible' || !document.hasFocus()) return
          focusedAt = Math.max(Date.now(), focusedAt + 1)
          update(true)
        }

        function close() {
          hidden = true
          publish(null, true)
        }

        function show() {
          hidden = false
          focus()
        }

        const disposeList = list.subscribe(schedule)
        const disposePanel = panel.subscribe(schedule)
        const heartbeat = setInterval(() => update(true), 4000)
        window.addEventListener('focus', focus)
        window.addEventListener('pagehide', close)
        window.addEventListener('pageshow', show)
        document.addEventListener('visibilitychange', focus)
        focus()

        return () => {
          close()
          disposeList()
          disposePanel()
          clearInterval(heartbeat)
          clearTimeout(pending)
          window.removeEventListener('focus', focus)
          window.removeEventListener('pagehide', close)
          window.removeEventListener('pageshow', show)
          document.removeEventListener('visibilitychange', focus)
        }
      }, 'dsh-skydive: current voice session'))
      // Rewrite the node, don't just skip when it exists: a hot reload keeps the previous
      // run's <style> in the document, and an early return would leave old rules applied
      // to markup that already expects the new ones.
      let styleNode = document.getElementById('dsh-skydive-settings-style')
      if (!styleNode) {
        styleNode = document.createElement('style')
        styleNode.id = 'dsh-skydive-settings-style'
        document.head.append(styleNode)
      }
      styleNode.textContent = style
      /**
       * Show this page's section in the main window's settings modal, switching away from
       * whichever section is up. The shell owns modal visibility: its store handle is the
       * ledger currency of the `sidebar.settings` entry, and its create() hands back the
       * mounted instance, whose openSection also opens the modal. Reports false when no
       * shell can be reached yet, so the caller leaves the request armed and retries
       * instead of dropping the click. Retired section ids (such as the old `skydive-mesh`
       * row) fall back to Skydive.
       * @param {string} sectionId - the settings section to open; unknown ids fall back to `skydive`.
       */
      function showSettingsSection(sectionId) {
        const targetId = SECTION_IDS.includes(sectionId) ? sectionId : SECTION_ID
        let entries
        let sections
        try {
          entries = ctx.slots.entries('sidebar.settings')
          sections = ctx.slots.entries('settings.section')
        } catch {
          return false
        }
        // openSection does not validate its id: opening one this page no longer occupies
        // would show the panel with no matching nav row and nothing in it.
        const ours = (sections ?? []).some((entry) => entry && entry.options && entry.options.id === targetId)
        if (!ours) return false
        for (const entry of entries ?? []) {
          // The handle rides the entry itself: SlotCore keeps only id/order/label/priority
          // inside `options`, and the mounted-store axis resolves `entry.store`.
          const handle = entry === undefined || entry === null
            ? undefined
            : entry.store ?? (entry.options === undefined ? undefined : entry.options.store)
          if (!handle || typeof handle !== 'object' || typeof handle.create !== 'function') continue
          let instance
          try {
            // A mounted shell returns the same instance every time; a bare store handle
            // would mint a fresh, invisible one per call — opening that helps nobody.
            instance = handle.create()
            if (instance !== handle.create()) continue
          } catch {
            continue
          }
          const openSection = instance && instance.actions ? instance.actions.openSection : undefined
          if (typeof openSection !== 'function') continue
          try {
            openSection(targetId)
          } catch {
            return false
          }
          return true
        }
        return false
      }
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: 25,
        label: () => copy().nav,
        inject: () => ({}),
      }, SkydiveSettingsSection))
      // Main-window bridge. The ball cannot reach this window, so it arms targets on the
      // host and this page consumes them. Bookmark jumps open a session through the
      // workspace navigator: a bare sessions.retain would stack a second mainView
      // reference while the current session keeps its own, and the main view would never
      // move. The settings row asks this page to show the Skydive section. Both are
      // confirmed with a POST via request() — mutate() lives inside the settings component
      // and is not in scope here.
      ctx.effect(() => {
        let openedKey = ''
        let openedSettingsAt = 0
        const poll = setInterval(() => { void consume(); void consumeSettings() }, 2000)
        async function consume() {
          let target
          try {
            target = await request('/.dsh-skydive/jump')
          } catch {
            return
          }
          const sessionId = target && typeof target.sessionId === 'string' ? target.sessionId : ''
          if (sessionId === '') {
            openedKey = ''
            return
          }
          // The arm timestamp makes the key: reading the same armed target
          // twice means the earlier confirm failed — re-confirm only, never
          // re-open, or every poll would yank the main view back.
          const key = `${sessionId}:${typeof target.at === 'number' ? target.at : 0}`
          if (key !== openedKey) {
            let workspace
            try {
              workspace = ctx.get('uiWorkspace')
            } catch {
              workspace = undefined
            }
            if (workspace === undefined || typeof workspace.openSession !== 'function') return
            try {
              workspace.openSession(sessionId)
            } catch {
              // The session may not be listed yet; the target stays armed until it expires.
              return
            }
            openedKey = key
          }
          try {
            await request('/.dsh-skydive/jump', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId }),
            })
          } catch {
            // Consuming is best-effort; the same-target guard above stops any yank loop.
          }
        }
        async function consumeSettings() {
          let target
          try {
            target = await request('/.dsh-skydive/settings-open')
          } catch {
            return
          }
          const at = target && typeof target.at === 'number' ? target.at : 0
          if (at === 0) {
            openedSettingsAt = 0
            return
          }
          // Older hosts only send `at`, and a retired section id may still arrive from an
          // older helper: both resolve to the Skydive section.
          const section = target && typeof target.section === 'string' ? target.section : SECTION_ID
          // Same guard as jumps, keyed on the arm timestamp: a confirm that got lost
          // re-confirms on the next poll instead of re-opening the panel.
          if (at !== openedSettingsAt) {
            if (!showSettingsSection(section)) {
              // The settings shell is not on the ledger yet (a cold launch composes
              // plugins after the first poll); the target stays armed and we retry.
              return
            }
            openedSettingsAt = at
          }
          try {
            await request('/.dsh-skydive/settings-open', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ at, section }),
            })
          } catch {
            // Consuming is best-effort; the arm timestamp guard stops any reopen loop.
          }
        }
        return () => {
          clearInterval(poll)
        }
      }, 'dsh-skydive: main-window bridge')
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})

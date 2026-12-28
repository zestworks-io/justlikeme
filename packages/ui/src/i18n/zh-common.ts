/**
 * Simplified Chinese shared by every screen: relative times, plural nouns, rule labels and scopes, platforms,
 * the app shell. Keys are the exact English text passed to t(). Area files put screen-specific text in their own file.
 *
 * Style: plain, short product Chinese. Keep "PR", "CLAUDE.md", "MCP", "cron" and product names as they are.
 * Terms (app and README.zh-CN.md): 规则 = rule, 红线 = red line, 收件箱 = Inbox, 规则手册 = playbook, 原话 = quote,
 * 动态 = Activity, agent 保留英文（不译作“Agent”）, 技能 = skill, 环境设置 = setup, 帮我决定 = Decide for me, 已排除 = left out,
 * 审阅 = review (suggestions), 审查 = review (code review, GitHub review comments), 应用 = apply.
 */
export const zh: Record<string, string> = {
  // macOS folder access (FolderNotice)
  'iCloud Drive': 'iCloud 云盘',
  'Already on? Turn it off and on again: after an update, macOS may not recognize the new version.':
    '已经开启了？请先关闭再重新开启：更新后，macOS 可能无法识别新版本。',
  'Open System Settings': '打开系统设置',

  // Relative times (format.ts)
  'just now': '刚刚',
  '{n} min ago': '{n} 分钟前',
  '{n} h ago': '{n} 小时前',
  yesterday: '昨天',
  '{n} days ago': '{n} 天前',

  // Plural nouns (plural() shows "3 条规则")
  rule: '条规则',
  rules: '条规则',
  'red line': '条红线',
  'red lines': '条红线',
  quote: '条原话',
  quotes: '条原话',
  change: '处改动',
  changes: '处改动',
  file: '个文件',
  skill: '个技能',
  skills: '个技能',
  files: '个文件',

  // Rule areas (DOMAIN_TITLES)
  'Testing — Mobile': '测试 — 移动端',
  'Testing — Web': '测试 — Web',
  Release: '发布',
  'Review & audit': '审查与审计',
  'Design & UX': '设计与体验',
  'Writing & docs': '写作与文档',
  'Work style': '工作方式',

  // Rule types (TYPE_LABEL)
  Rule: '规则',
  Procedure: '流程',
  Setup: '环境设置',
  'Red line': '红线',

  // Scopes (scopeLabel)
  'All projects': '所有项目',

  // Trait names (traitLabel)
  Web: 'Web',

  // App shell (App.tsx)
  Inbox: '收件箱',
  Playbooks: '规则手册',
  Activity: '动态',
  Sessions: '会话',
  Session: '会话',
  'Untitled session': '未命名会话',
  'Nothing you said here was read.': '这个会话里没有读取到你说的话。',
  'Show what {agent} said before this': '显示 {agent} 在这之前说的话',
  'You only pasted this.': '这条只是你粘贴的内容。',
  '{agent}, {when}': '{agent}，{when}',
  'for {time}': '持续 {time}',
  'Copy resume command': '复制恢复会话的命令',
  "Only your own words are kept. The agent's replies show as the last thing it said before each message.": '只保存你自己说的话。Agent 的回复只显示它在你每条消息之前说的最后一段。',
  Settings: '设置',
  Main: '主导航',
  'Starting…': '正在启动…',
  "Your agents, working just like you.": "让你的 agent 像你一样工作。",
  'This window is not connected. Open JustLikeMe from the app or run `jlm ui`.': '此窗口未连接。请从应用中打开 JustLikeMe，或运行 `jlm ui`。',
  '{agent} unavailable': '{agent} 不可用',
  '{agent} uses an API key': '{agent} 正在使用 API 密钥',
  '{agent} needs a look': '{agent} 需要检查',
  '{agent} ready': '{agent} 已就绪',
  'version unknown': '版本未知',
  '{status}: not signed in': '{status}：未登录',
  '{rules} learned': '已学到 {rules}',

  // Shared words
  'Loading…': '正在加载…',
  Remove: '移除',

  // Service errors the app writes itself (api.ts)
  'Not connected to the JustLikeMe service': '未连接到 JustLikeMe 服务',
  'Request failed ({status})': '请求失败（{status}）',

  // Desktop notifications (notify.ts)

  // Shared messages (messages.ts)
  Copied: '已复制',
  'Select the text and copy it — the clipboard is not available here.': '这里无法使用剪贴板，请选中文字后手动复制。',

  // Shared words
  Name: '名称',
  'Built in': '内置',
  'Open on GitHub': '在 GitHub 上打开',
  Cancel: '取消',
  Save: '保存',
  'Applying…': '正在应用…',
  Result: '结果',
  Failed: '失败',
  Undo: '撤销',
  Close: '关闭',
  Run: '运行',
  Running: '运行中',
  Done: '已完成',
  Ready: '就绪',
  Projects: '项目',
  'Saving…': '正在保存…',
  'Red lines': '红线',
  '{n} min': '{n} 分钟',
  'Check again': '再检查一次',
  '{scope} · left out': '{scope} · 已排除',

  // Service, notices and live updates
  "JustLikeMe's service is not answering.": 'JustLikeMe 的服务没有响应。',
  'Reconnecting… If this stays, quit JustLikeMe and open it again.': '正在重新连接… 如果一直这样，请退出 JustLikeMe 再重新打开。',
  'Reconnecting… If this stays, run `jlm ui` in a terminal and use the window it opens.': '正在重新连接… 如果一直这样，请在终端运行 `jlm ui`，并使用它打开的窗口。',
  'Back to the default, as what was saved could not be read: {settings}.': '保存的内容无法读取，已恢复为默认值：{settings}。',
  'JustLikeMe could not show this: {error}': 'JustLikeMe 无法显示：{error}',
  'Reload': '重新加载',
  'This page could not be shown': '无法显示此页面',
  'Not saved: {error}': '未保存：{error}',
  'Learning is waiting': '学习正在等待',
  "Your agent's usage limit is reached. It tries again {when}.": '你的 agent 已达到用量上限。将在 {when} 重试。',
  "Waiting for your agent's usage limit, tries again {when}": '正在等待 agent 的用量上限重置，将在 {when} 重试',
  "Learning can't run": '学习无法运行',
  '{agent} was not found. Open JustLikeMe, then Agents, to see how to install it.': '未找到 {agent}。请打开 JustLikeMe 的“Agent”页面查看安装方法。',
  '{agent} is signed out. Open JustLikeMe, then Agents, to see how to sign in.': '{agent} 未登录。请打开 JustLikeMe 的“Agent”页面查看登录方法。',
  '{decisions} waiting': '{decisions}',
  'Waiting for you in JustLikeMe': 'JustLikeMe 中有内容等你处理',

  // What to do about a failed run (messages.ts NEXT_STEP)
  'Install your agent, or choose another one in Settings → Learning.': '请安装你的 agent，或在“设置 → 学习”中改选另一个。',
  'Sign in to your agent in a terminal, then try again.': '请在终端登录你的 agent，然后再试一次。',
  'Your agent is out of usage. Try again after it resets, or add credits.': '你的 agent 用量已用完。请等用量重置后再试，或加购额度。',
  'Your agent could not be reached. Check your connection, then try again.': '无法连接到你的 agent。请检查网络连接，然后再试一次。',
  "This month's learning budget is used up. Raise it in Settings → Learning, or wait for next month.": '这个月的学习预算已用完。请在“设置 → 学习”中调高，或等到下个月。',
  'Your agent took too long to answer. Try again later.': '你的 agent 太久没有回应。请稍后再试。',
  'Your agent gave an answer that could not be read. Try again later.': '无法读取你的 agent 给出的回答。请稍后再试。',
  'Your agent stopped with an error. Try again later.': '你的 agent 因出错而停止。请稍后再试。',
};

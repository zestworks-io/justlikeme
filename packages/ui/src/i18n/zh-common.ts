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
  'macOS is asking whether JustLikeMe may open your {folder} folder. Click Allow in that dialog; until then, projects there are left out.':
    'macOS 正在询问 JustLikeMe 能否访问你的“{folder}”文件夹。请在弹出的对话框里点“允许”；在此之前，那里的项目会被跳过。',
  "JustLikeMe can't open your {folder} folder, so projects there are left out. Turn it on in System Settings → Privacy & Security → Files & Folders.":
    'JustLikeMe 无法访问你的“{folder}”文件夹，那里的项目会被跳过。请在“系统设置 → 隐私与安全性 → 文件与文件夹”中开启。',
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
  Open: '打开',

  // Service errors the app writes itself (api.ts)
  'Not connected to the JustLikeMe service': '未连接到 JustLikeMe 服务',
  'Request failed ({status})': '请求失败（{status}）',

  // Desktop notifications (notify.ts)
  'Learning paused': '学习已暂停',
  '{reason}. Resume it from the inbox.': '{reason}。可以在收件箱中恢复。',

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
  Review: '审阅',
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
};

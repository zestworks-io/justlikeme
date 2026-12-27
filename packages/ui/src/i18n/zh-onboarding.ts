/** Simplified Chinese for the onboarding screens. Keys are the exact English text passed to t(). */
export const zh: Record<string, string> = {
  // AgentCheck
  'Ready, {version}': '就绪，{version}',
  Ready: '就绪',
  'Needs sign-in': '需要登录',
  'Not installed': '未安装',
  'JustLikeMe needs Claude Code, Codex or Gemini CLI installed and signed in — it uses one of them to read your history. Run one of the commands above, then check again.':
    'JustLikeMe 需要已安装并登录的 Claude Code、Codex 或 Gemini CLI — 它通过其中之一读取你的历史记录。运行上面任一命令后，再检查一次。',

  // Onboarding project picker
  'Choose which projects to learn from. Unchecked projects are left out and what was read from them is forgotten.':
    '选择要从哪些项目中学习。未勾选的项目会被排除，从中读取的内容也会被遗忘。',
  '{path}, {n} sessions': '{path}，{n} 个会话',
  'Projects to learn from: {n} of {total}': '要学习的项目：{n} / {total}',
  'Start learning': '开始学习',
  'macOS may ask whether JustLikeMe can open folders like Desktop or Documents. Click Allow so it can read the projects there.':
    'macOS 可能会询问 JustLikeMe 能否访问“桌面”“文稿”等文件夹。请点“允许”，这样它才能读取那里的项目。',

  // Onboarding steps
  'Last 30 days': '最近 30 天',
  'Last 90 days': '最近 90 天',
  'Last year': '最近一年',
  'Stopped early: {error}. What was learned so far is kept, and JustLikeMe learns the rest later on its own.': '已提前停止：{error}。已学到的内容会保留，其余的 JustLikeMe 之后会自动学习。',
  Continue: '继续',
  'Check your tools': '检查你的工具',
  'Teach your agents how you work': '让你的 agent 学会你的工作方式',
  "JustLikeMe reads what you've said to your coding agents on this computer, and turns your repeated instructions into rules you approve. Nothing leaves this computer except short excerpts sent through your own Claude Code, Codex or Gemini CLI.":
    'JustLikeMe 会读取你在这台电脑上对编程 agent 说过的话，把你反复给出的指示整理成由你批准的规则。除了通过你自己的 Claude Code、Codex 或 Gemini CLI 发送的简短片段，任何内容都不会离开这台电脑。',
  'Step {n} of {total}': '第 {n} 步，共 {total} 步',
  'Check again': '再检查一次',
  'Try again': '重试',
  'How far back should it read?': '要读取多久以前的记录？',
  'History range': '历史范围',
  'Found {prompts} things you said across {sessions} sessions (about {k}k characters). Learning from them uses your {agent} plan.':
    '在 {sessions} 个会话中找到你说过的 {prompts} 条内容（约 {k}k 字符）。从中学习会使用你的 {agent} 套餐额度。',
  'Reading…': '正在读取…',
  'Learning how you work': '正在学习你的工作方式',
  'Read {done} of {total} messages': '已读取 {done} / {total} 条消息',
  'Read all {total} messages. Combining similar rules…': '已读完全部 {total} 条消息，正在合并相似的规则…',
  'This can take a few minutes.': '这可能需要几分钟。',
  'Progress is saved as it goes. If JustLikeMe quits, it continues from here next time.': '进度会随时保存。如果 JustLikeMe 退出，下次会从这里继续。',
  Finish: '完成',

  // Your playbooks (StartingPlaybooks)
  'Your playbooks': '你的规则手册',
  'Your rules are sorted into playbooks. Each one becomes a skill your agents load when their work matches. Keep the ones that fit how you work.':
    '你的规则会按规则手册分类。每本规则手册都会成为一个技能，agent 做相关工作时会加载它。保留符合你工作方式的那些。',
  '{n} rules and suggestions found': '找到 {n} 条规则和建议',
  '{n} rule or suggestion found': '找到 {n} 条规则或建议',
  '{n} of your projects calls AI models': '你有 {n} 个项目调用 AI 模型',
  '{n} of your projects call AI models': '你有 {n} 个项目调用 AI 模型',
  'Fits {n} of your projects': '适合你的 {n} 个项目',
  'Nothing found for it yet': '暂时没有相关内容',
  'From what you said': '来自你说过的话',
  'Keep {name}': '保留“{name}”',
  '{rules} · for {when}': '{rules} · 适用于：{when}',
  'they move to Work style': '它们会移到“工作方式”',
  'You can add, rename or remove playbooks later on the Playbooks page, and learning suggests new ones as you work.':
    '之后可以在“规则手册”页面添加、重命名或删除规则手册；你继续工作时，学习也会建议新的规则手册。',
  'Learning sends short excerpts of what you said to your {agent} account, with secrets redacted. Each run shows its token use under Activity, and you can set a monthly budget in Settings → Learning.':
    '学习会把你说过的话的简短片段发送到你的 {agent} 账户，其中的密钥等机密信息会被隐去。每次运行用了多少 token 可以在“动态”中查看，每月预算可以在“设置 → 学习”中设置。',
};

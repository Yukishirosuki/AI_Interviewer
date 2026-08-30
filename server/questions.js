// Question bank for the AI interviewer.
// 10 rotating questions, each with an optional fixed follow-up.
// Per plan: keep a small, tightly-scoped set. Content-lean, expression-focused.

module.exports = [
  {
    id: 'q1',
    category: 'opening',
    text: '请你用一分钟做个自我介绍。',
    followup: null,
    // key points the interviewer would look for in content-gap analysis
    expect: ['name/role', 'match to position', 'key strength'],
  },
  {
    id: 'q2',
    category: 'experience',
    text: '讲一个你最有挑战的项目。',
    followup: '你在其中的具体分工是什么？',
    expect: ['project context', 'your specific role', 'challenge', 'result'],
  },
  {
    id: 'q3',
    category: 'motivation',
    text: '你为什么适合这个岗位？',
    followup: null,
    expect: ['self-match', 'evidence', 'position understanding'],
  },
  {
    id: 'q4',
    category: 'experience',
    text: '说一次你和团队成员意见冲突的经历，你是怎么处理的？',
    followup: '结果如何？',
    expect: ['situation', 'your action', 'resolution', 'result'],
  },
  {
    id: 'q5',
    category: 'skill',
    text: '你最近深入学的一个技术是什么？为什么学它？',
    followup: null,
    expect: ['what', 'motivation', 'depth/proof'],
  },
  {
    id: 'q6',
    category: 'failure',
    text: '讲一次你失败的经历，以及你从中学到了什么。',
    followup: '如果再给你一次机会，你会怎么做？',
    expect: ['honest failure', 'your responsibility', 'learning', 'changed behavior'],
  },
  {
    id: 'q7',
    category: 'motivation',
    text: '你未来三到五年的职业规划是什么？',
    followup: null,
    expect: ['direction', 'reasonableness', 'commitment'],
  },
  {
    id: 'q8',
    category: 'experience',
    text: '你在项目里做过最难的决策是什么？',
    followup: '你是怎么权衡的？',
    expect: ['the decision', 'tradeoffs', 'rationale', 'outcome'],
  },
  {
    id: 'q9',
    category: 'skill',
    text: '如果你的方案被否定了，你会怎么办？',
    followup: null,
    expect: ['response', 'listen', 'improve', 'collaborate'],
  },
  {
    id: 'q10',
    category: 'opening',
    text: '除了简历上的内容，你还有什么想让我了解的？',
    followup: null,
    expect: ['differentiator', 'personality', 'fit'],
  },
];

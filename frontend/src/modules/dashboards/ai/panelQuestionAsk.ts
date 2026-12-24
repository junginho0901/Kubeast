import type { AssistState } from './useAssist'

type Task = Parameters<AssistState['run']>[0]

// What a panel editor chip asks: the "Explain this panel" task with the chip's words as the person's words.
export const PANEL_QUESTION_TASK: Task = 'explain_panel'

export const askPanelQuestion = (run: (task: Task, text: string) => Promise<void>, question: string): void => {
  void run(PANEL_QUESTION_TASK, question)
}

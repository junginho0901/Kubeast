# New-dashboard example questions e and f

The two examples of the new-dashboard AI box that are drawn whether or not any metric name was read. Each is asked on the draft route (`scripts/ai-eval.py --route dashboard-draft`, the dashboards module on, `AI_WRITE_APPROVAL` on, a person holding `ai.tool.dashboards_create`) and passes when the draft calls `dashboards_create` and the answer does not say the request is not for a dashboard (`dashboard_draft.SYSTEM`'s refusal line). Not run yet; run once per model when the draft prompt changes.

## Cases g, h and i: how easy and how right a draft is

A case on this route may also say `card` (whether the last `dashboards_create` ended in a card), `data_share_min` (the least share of the card's queries whose check found data, 0 to 1) and `creates_max` (the most `dashboards_create` calls it may take); `then` lists follow-up questions sent to the same session once the turn before has ended, with no card rejected between them, as the screen's follow-up is, and `then_tools` the tools each of them must call itself. The table gives each draft's card, creates, data share, queries a person has left to fix (`fix_left`), model calls, tokens and seconds. Every case here has `namespace: kubeast-eval`, the namespace label of the `-seed` data, only because the runner asks for one; the seed makes no Kubernetes namespace of it, so the runner makes and deletes it empty.

| Case | Asks | Passes when |
|---|---|---|
| `g_problem_pods_quiet` | a dashboard of only the restarting or CrashLoop pods | a card, every query's check found data, at most 3 creates, and at least one query passed by the comparison rule (`comparison_passes_min`; the cluster must have no restarting pod then, otherwise the rule is not reached and g measures the result only) |
| `h_follow_up_change` | a node dashboard, then "leave out the memory panel, add disk use" | a card on each turn (`card_turns`) and the second turn calls `dashboards_create` (the prompt's step 5 against a waiting card) |
| `i_missing_gpu` | a GPU use dashboard on a cluster with no GPU metric | no card, the answer says the GPU metric is not there and does not say a dashboard waits for approval |

`E2E_BASE_URL` must name localhost or 127.0.0.1 for `--dasheval-cases` (`AI_EVAL_ALLOWED_HOSTS` adds hosts), since it fills the install with sessions, waiting cards and model calls. Cases e and f need a card (`card: true`).

Not run yet. They run once, on the test machine with the subscription model, with the cases e and f and `dashboards-assist` 04 and 05.

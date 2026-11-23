# The process stopped. The Session did not disappear.

Runtime: 75 seconds

| Time | Picture | Voiceover / on-screen copy |
| --- | --- | --- |
| 0–05 | Console: an order-risk Agent is running. Highlight its pending Open Atlas query. The main-node terminal is visible in a narrow secondary panel. | `An Agent is investigating orders that may miss their delivery date.` |
| 05–10 | The process is stopped. Console changes from running to interrupted. The Slack request remains visible. | `Then the process stops before the work is delivered.` |
| 10–17 | Freeze on the Session Event Log, showing committed work before the interruption. | `The Session does not disappear. Its committed messages, tool calls, and results are already in the event trail.` |
| 17–28 | Start main-node again. Show the recovery scan and the Session state moving to idle. Use a small label: `Recorded at 4× speed` if the wait is compressed. | `On restart, OMA finds the unfinished turn and reconciles it into a consistent Session.` |
| 28–38 | Console Event Log: interrupted event / placeholder result, then the idle status. Zoom on the status. | `It does not pretend the old model request finished. The operator can see exactly where the run stopped.` |
| 38–48 | The operator selects Continue in the same Session and submits a concise follow-up. | `Now the operator chooses to continue the same Session, with its durable history intact.` |
| 48–61 | Show the Agent querying Open Atlas and producing the order-risk result. | `The Agent uses that history to complete the investigation and connect its answer to evidence.` |
| 61–68 | Slack thread receives the final reply. | `The business gets the answer. The team keeps the run record.` |
| 68–75 | Return to a clean OMA Control Surface frame with CTA. | `Run agents where your systems live. Explore the recovery story.` |

## Capture order

1. Capture the running Session through the stop event in one uninterrupted take.
2. Capture service restart and recovery through idle in a second take.
3. Capture Continue through final Slack reply in a third take.
4. Capture clean stills of the Event Log and the final Slack response for cutaways.

## Editor notes

- Keep actual terminal commands out of the final cut unless they help establish that this is a process-level interruption.
- The key visual transition is `running → interrupted → recovered to idle → continued → completed`.
- Use only a restrained progress sound and no alarm-like effects.

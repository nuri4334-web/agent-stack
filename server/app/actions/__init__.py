"""Actions (Sprint 6, S6-15): the assistant writes to Slack, Jira or GitHub only through an approved action.

An action is proposed by the user's own command (`commands.py`) or by server code (`store.create_action`), never by a
text inside a Slack message, a Jira item or code. Nothing happens before its approver approves it, and every check is
made again at approval (`checks.py`, then the executor's own `recheck`). The AI has no tool and never takes part.
"""

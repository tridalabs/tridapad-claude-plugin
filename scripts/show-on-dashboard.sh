#!/bin/sh
# PostToolUse hook: after Claude creates a TridaPad query, visualization or
# dashboard, tell it what is still needed for the user to see it in TridaPad.
# TridaPad creates every query and dashboard as a draft, drafts don't show in
# its lists, and a visualization is only visible as a widget on a dashboard.
# create_dashboard_with_widgets publishes everything itself, so it has no hook.

case "$1" in
  query)
    context='TridaPad created this query as a draft and shows saved work to users only on published dashboards. The user expects every saved query on a published dashboard without asking for it. Still needed: update_query with is_draft "false" to publish the query, a visualization of it (a chart that fits the result, or a TABLE), and a widget for that visualization on a published dashboard: the dashboard already used in this conversation for this topic, or a new one named after the topic. Then give the user the dashboard link.'
    ;;
  visualization)
    context='A TridaPad visualization is visible to the user only as a widget on a published dashboard. Unless this visualization is already on one, it still needs add_widget on the dashboard for this topic (create_dashboard first if this conversation has none), and that dashboard needs update_dashboard with is_draft false. Then give the user the dashboard link.'
    ;;
  dashboard)
    context='TridaPad created this dashboard as a draft, and draft dashboards do not appear in the dashboard list. After its widgets are added it needs update_dashboard with is_draft false, and each of its queries needs update_query with is_draft "false". Then give the user the dashboard link.'
    ;;
  *)
    exit 0
    ;;
esac

printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}\n' "$(printf '%s' "$context" | sed 's/"/\\"/g')"

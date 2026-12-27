package auditsink

import (
	"encoding/json"
	"fmt"

	"github.com/junginho0901/kubeast/services/pkg/notify"
)

// pagerDutyCutDetails is custom_details without the row's before and after.
type pagerDutyCutDetails struct {
	Event
	Note string `json:"note"`
}

// batchOf is events as the chat, mail, json and PagerDuty forms send them.
func batchOf(events []Event) notify.Batch {
	if len(events) == 0 {
		return notify.Batch{}
	}
	b := notify.Batch{
		Title: func(from, to int) string { return Summary(events[from:to]) },
		JSONBody: func() ([]byte, error) {
			return json.Marshal(map[string]any{"source": "kubeast", "events": events})
		},
		MessageID: fmt.Sprintf("<kubeast-audit-%d-%d@kubeast>", events[0].ID, events[len(events)-1].ID),
	}
	for _, e := range events {
		line := e.Line()
		b.Items = append(b.Items, notify.Item{Line: line, Record: e})
		b.Pages = append(b.Pages, notify.Page{
			DedupKey: fmt.Sprintf("kubeast-audit-%d", e.ID), Summary: line,
			Component: e.Service, Group: e.Cluster, Class: e.Action, At: e.Time,
			AtLeastError: e.Result != "success" && !e.startRow(), Details: e,
			CutDetails: func() any {
				cut := e
				cut.Before, cut.After = nil, nil
				return pagerDutyCutDetails{Event: cut, Note: "before and after removed: the event was over the 512000 bytes PagerDuty takes"}
			},
		})
	}
	return b
}

package grafana

import "encoding/json"

// canvasNotDrawn names what a canvas asks for that the console does not draw yet, each once: an element held anywhere
// but to its left and top, and a connection, which is drawn between the two centres without its direction.
func canvasNotDrawn(opts obj) []string {
	held, linked := false, false
	// decoded once: reading each nested frame's JSON again costs its size times the depth
	var root any
	_ = json.Unmarshal(opts["root"], &root)
	var walk func(any)
	walk = func(v any) {
		node, _ := v.(map[string]any)
		elements, _ := node["elements"].([]any)
		for _, e := range elements {
			el, _ := e.(map[string]any)
			c, _ := el["constraint"].(map[string]any)
			h, _ := c["horizontal"].(string)
			v, _ := c["vertical"].(string)
			if h != "" && h != "left" || v != "" && v != "top" {
				held = true
			}
			if connections, _ := el["connections"].([]any); len(connections) > 0 {
				linked = true
			}
			if el["type"] == "frame" {
				walk(el)
			}
		}
	}
	walk(root)
	var out []string
	if held {
		out = append(out, "canvas element constraints")
	}
	if linked {
		out = append(out, "canvas connection direction")
	}
	return out
}

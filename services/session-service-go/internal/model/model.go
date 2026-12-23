package model

import (
	"encoding/json"
	"time"
)

// Session represents a chat session.
type Session struct {
	ID           string    `json:"id"`
	UserID       string    `json:"user_id"`
	ClusterID    string    `json:"cluster_id,omitempty"`
	Title        string    `json:"title"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
	MessageCount int       `json:"message_count,omitempty"`
}

// Message represents a chat message.
type Message struct {
	ID        int              `json:"id"`
	SessionID string           `json:"session_id,omitempty"`
	Role      string           `json:"role"`
	Content   string           `json:"content"`
	ToolCalls *json.RawMessage `json:"tool_calls"`
	Usage     *json.RawMessage `json:"usage,omitempty"` // the answered turn's tokens (assistant messages)
	CreatedAt time.Time        `json:"created_at"`
}

// SessionContext holds tool execution state for a session.
type SessionContext struct {
	ID        int              `json:"id"`
	SessionID string           `json:"session_id"`
	State     *json.RawMessage `json:"state"`
	Cache     *json.RawMessage `json:"cache"`
	UpdatedAt time.Time        `json:"updated_at"`
}

// OpenApproval is a write tool approval deleted with its conversation while still approved: no outcome of its call
// had been written yet. Ids and names only, never the call's arguments.
type OpenApproval struct {
	ID         string     `json:"id"`
	Tool       string     `json:"tool"`
	Cluster    string     `json:"cluster"`
	ApprovedAt *time.Time `json:"approved_at"`
}

// --- Request / Response DTOs ---

// CreateSessionRequest is the request body for creating a session.
type CreateSessionRequest struct {
	Title string `json:"title"`
}

// UpdateSessionRequest is the request body for updating a session title.
type UpdateSessionRequest struct {
	Title string `json:"title"`
}

// MessageRequest represents a single message in SaveMessagesRequest.
type MessageRequest struct {
	Role      string           `json:"role"`
	Content   string           `json:"content"`
	ToolCalls *json.RawMessage `json:"tool_calls,omitempty"`
	// Stopped: an answer the user stopped part way; stored as usage {"stopped": true} (no token counts are taken here).
	Stopped bool `json:"stopped,omitempty"`
	// Failed: an answer whose stream was cut before it ended, saved by the page as it showed; stored as usage
	// {"failed": true}, the marker ai-service writes with a turn an error ended.
	Failed bool `json:"failed,omitempty"`
	// Answers: the question this answer is to. It is saved only while that question is the conversation's newest
	// message: a stream that lost only its end had its whole answer saved by ai-service already.
	Answers *string `json:"answers,omitempty"`
}

// SaveMessagesRequest is the request body for saving messages.
type SaveMessagesRequest struct {
	Messages []MessageRequest `json:"messages"`
}

// SessionResponse is the API response for a session (list / create / update).
type SessionResponse struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
	MessageCount int       `json:"message_count"`
}

// SessionDetailResponse is the API response for session detail (with messages).
type SessionDetailResponse struct {
	ID        string            `json:"id"`
	Title     string            `json:"title"`
	CreatedAt time.Time         `json:"created_at"`
	UpdatedAt time.Time         `json:"updated_at"`
	Messages  []MessageResponse `json:"messages"`
	// MessagesBefore counts the conversation's messages older than Messages, which holds the newest page.
	MessagesBefore int `json:"messages_before"`
	// ClusterID is the cluster the conversation was started on ("" for one started on none), where a chat graph's
	// "Save as panel" saves its query.
	ClusterID string `json:"cluster_id"`
}

// MessageResponse is a message in the session detail response.
type MessageResponse struct {
	ID        int              `json:"id"`
	Role      string           `json:"role"`
	Content   string           `json:"content"`
	ToolCalls *json.RawMessage `json:"tool_calls"`
	Usage     *json.RawMessage `json:"usage,omitempty"`
	CreatedAt time.Time        `json:"created_at"`
}

package sharedwatch

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

// NoticeChannel, with the Redis database number after it (NoticeChannelFor), carries a notice per change of the off
// list. A notice holds a version and the process that sent it, never the list: whoever hears one reads the list from
// the database, so a forged notice costs one read. Pub/sub delivers a message at most once; a notice lost costs the
// time until the next reading.
const NoticeChannel = "kubeast:sharedwatch:changed"

// NoticeChannelFor is the channel of the install whose keys are in database db (pub/sub ignores database numbers).
func NoticeChannelFor(db int) string { return NoticeChannel + ":" + strconv.Itoa(db) }

const (
	noticeTimeout    = 2 * time.Second
	noticeMaxPayload = 256
)

type notice struct {
	Version int64  `json:"version"`
	From    string `json:"from"`
}

// Notices publishes and hears the off list's notices on Redis.
type Notices struct {
	rdb     *redis.Client
	channel string
	self    string
}

// NewNotices is the notices over rdb; nil without Redis.
func NewNotices(rdb *redis.Client) *Notices {
	if rdb == nil {
		return nil
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return &Notices{rdb: rdb, channel: NoticeChannelFor(rdb.Options().DB), self: hex.EncodeToString(b)}
}

// Publish tells the other replicas the off list changed to version. A publish that fails is logged; they read it on
// their clock.
func (n *Notices) Publish(ctx context.Context, version int64) {
	if n == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), noticeTimeout)
	defer cancel()
	payload, _ := json.Marshal(notice{Version: version, From: n.self})
	if err := n.rdb.Publish(ctx, n.channel, payload).Err(); err != nil {
		slog.Warn("shared live lists: the off list's notice was not published; the other replicas read it on their clock", "err", err)
	}
}

// Listen asks for a reading on read for each notice of another process, and once each time it subscribes again after
// a lost connection (the notices sent meanwhile are gone), until ctx ends. read holds one request: one already waiting
// stands for the next.
func (n *Notices) Listen(ctx context.Context, read chan<- struct{}) {
	if n == nil {
		return
	}
	ps := n.rdb.Subscribe(ctx, n.channel)
	defer ps.Close()
	ask := func() {
		select {
		case read <- struct{}{}:
		default:
		}
	}
	msgs := ps.ChannelWithSubscriptions()
	for {
		select {
		case <-ctx.Done():
			return
		case m, ok := <-msgs:
			if !ok {
				return
			}
			switch m := m.(type) {
			case *redis.Subscription:
				if m.Kind == "subscribe" {
					ask()
				}
			case *redis.Message:
				if len(m.Payload) > noticeMaxPayload {
					continue
				}
				var got notice
				if err := json.Unmarshal([]byte(m.Payload), &got); err != nil || got.From == n.self {
					continue
				}
				ask()
			}
		}
	}
}

// Package github is the controller's connection to GitHub as a GitHub App:
// with the app's identity (services/pkg/githubapp) it asks the GraphQL API
// for what polling and a build need — the heads of many repositories in one
// query, and a commit with its pipeline file in another. Everything a webhook
// says is read again here before a build.
package github

import "github.com/junginho0901/kubeast/services/pkg/githubapp"

type (
	App      = githubapp.App
	Token    = githubapp.Token
	APIError = githubapp.APIError
)

const (
	APIVersion     = githubapp.APIVersion
	DefaultBaseURL = githubapp.DefaultBaseURL
	RefreshBefore  = githubapp.RefreshBefore
	MinKeyBits     = githubapp.MinKeyBits
)

var (
	ErrKeyTooSmall  = githubapp.ErrKeyTooSmall
	ParsePrivateKey = githubapp.ParsePrivateKey
)

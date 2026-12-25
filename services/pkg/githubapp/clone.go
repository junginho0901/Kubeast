package githubapp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// CloneToken makes a token that can only read one repository's contents,
// for a build's checkout container (design ⓒ §7: no other container sees
// it). GitHub narrows an installation token to the repositories and
// permissions asked for, and never past what the app was granted. The token
// is not cached: each build gets its own, valid for an hour from now.
func (a *App) CloneToken(ctx context.Context, installation int64, repo string) (Token, error) {
	if installation <= 0 {
		return Token{}, errors.New("github: no installation ID")
	}
	_, name, err := SplitRepo(repo)
	if err != nil {
		return Token{}, err
	}
	return a.scopedToken(ctx, installation, map[string]any{
		"repositories": []string{name},
		"permissions":  map[string]string{"contents": "read"},
	})
}

// ErrRepoNotGranted: the token GitHub issued is not for the repository asked
// for.
var ErrRepoNotGranted = errors.New("github: the app's installation does not have this repository")

type repoKey struct {
	installation      int64
	repo, permissions string
}

func newRepoKey(installation int64, repo string, permissions map[string]string) (repoKey, error) {
	p, err := json.Marshal(permissions) // map keys come out sorted
	return repoKey{installation, strings.ToLower(repo), string(p)}, err
}

// RepoToken returns a token narrowed to one repository and the permissions,
// from the cache while more than RefreshBefore of it is left. The request
// names the repository without its owner, so GitHub's answer must name repo
// itself: the installation's account may have another of the same name.
func (a *App) RepoToken(ctx context.Context, installation int64, repo string, permissions map[string]string) (Token, error) {
	if installation <= 0 {
		return Token{}, errors.New("github: no installation ID")
	}
	_, name, err := SplitRepo(repo)
	if err != nil {
		return Token{}, err
	}
	// GitHub gives a request without permissions everything the app was granted.
	if len(permissions) == 0 {
		return Token{}, errors.New("github: no permissions for the repository token")
	}
	key, err := newRepoKey(installation, repo, permissions)
	if err != nil {
		return Token{}, err
	}
	a.repoMu.Lock()
	t, ok := a.repoTokens[key]
	a.repoMu.Unlock()
	if ok && a.Clock().Before(t.ExpiresAt.Add(-RefreshBefore)) {
		return t, nil
	}
	t, raw, err := a.requestToken(ctx, installation, map[string]any{
		"repositories": []string{name},
		"permissions":  permissions,
	})
	if err != nil {
		return Token{}, err
	}
	var granted []struct {
		FullName string `json:"full_name"`
	}
	if json.Unmarshal(raw, &granted) != nil || len(granted) != 1 || !strings.EqualFold(granted[0].FullName, repo) {
		return Token{}, fmt.Errorf("%w: %s", ErrRepoNotGranted, repo)
	}
	a.repoMu.Lock()
	defer a.repoMu.Unlock()
	if a.repoTokens == nil {
		a.repoTokens = map[repoKey]Token{}
	}
	a.repoTokens[key] = t
	return t, nil
}

// ForgetRepo drops a cached RepoToken, after GitHub refused it; Forget does
// not reach these.
func (a *App) ForgetRepo(installation int64, repo string, permissions map[string]string) {
	key, err := newRepoKey(installation, repo, permissions)
	if err != nil {
		return
	}
	a.repoMu.Lock()
	defer a.repoMu.Unlock()
	delete(a.repoTokens, key)
}

var repoNameRe = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`)

// SplitRepo splits "owner/name". It also refuses "." and ".." as either part:
// the parts go into REST paths (/repos/{owner}/{name}/…), where they would
// move the path.
func SplitRepo(repo string) (string, string, error) {
	owner, name, _ := strings.Cut(repo, "/")
	if !repoNameRe.MatchString(repo) || strings.Trim(owner, ".") == "" || strings.Trim(name, ".") == "" {
		return "", "", fmt.Errorf("github: %q is not owner/name", repo)
	}
	return owner, name, nil
}

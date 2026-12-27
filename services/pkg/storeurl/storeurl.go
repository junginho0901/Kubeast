// Package storeurl is the address rule for the metrics and log store URLs registered on a cluster. Whoever may edit a
// cluster names an address that k8s-service then calls with its own network position, so the rule runs when the URL is
// saved, before each request and when a name has resolved to an address. Rule runs it for other addresses a service
// sends to, the installer's too, to which only the first line applies.
//
//   - Cloud metadata and link-local addresses are never called.
//   - The service's own machine (loopback, unspecified) and addresses nothing answers on are called only when their host
//     is on the allow list.
//   - Anything else, private ranges included, is open while the list is empty: stores in the cluster or the company
//     network are the usual case. With a list, only the hosts on it.
//
// An IPv6 form counts as each IPv4 address it carries. The chart's own store URLs are the installer's and do not come
// through here.
//
// Through a proxy in the service's environment (HTTP_PROXY, HTTPS_PROXY) only the host as written is checked: the proxy
// resolves the name and connects, so the dial check sees the proxy's address. A host under NO_PROXY is dialled here and
// checked. ai-service's model connections make the same choice (app/services/model_http.py).
package storeurl

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"syscall"
	"time"
)

// ServiceValueWarning is what an answer of a metrics store that is a Service registered with a cluster value or a tenant
// says (k8s-service, among its "warnings"). It is about the registration, not about data the store left out.
// The frontend knows both by how they begin (useConditionWhy.ts, REGISTRATION_WARNINGS): change them together.
const ServiceValueWarning = "this metrics store is a Service: the cluster value and the tenant of its registration are not applied to queries, so the answer may hold other clusters' series; name the store by its URL to have them applied"

// MixedClustersWarning is what an answer says when its metrics store holds several clusters and nothing narrows it to
// this one (k8s-service). It is about the registration too.
const MixedClustersWarning = "This store holds several clusters and this cluster has no cluster value, so the numbers may include other clusters': set it in Admin → Clusters."

// AllowedHostsEnv lists exact hosts and ".suffix" entries (the host and every subdomain), comma-separated, as
// AI_BASE_URL_ALLOWED_HOSTS does for model URLs. Read on every call.
const AllowedHostsEnv = "CLUSTER_STORE_ALLOWED_HOSTS"

const allowedHostsValue = "features.clusterStoreAllowedHosts"

// Rule says which addresses may be connected to. Cloud metadata and link-local addresses never are.
type Rule struct {
	// Installer: whoever installed Kubeast wrote the address, so nothing else is refused.
	Installer bool
	// Setting is the values path of the allow list, for the words of a refusal.
	Setting string
	// Allowed is the allow list, in lower case, read on every check; nil is an empty one.
	Allowed func() []string
}

// Refusal is why a Rule refused an address. It names no address.
type Refusal string

func (r Refusal) Error() string { return string(r) }

const errMetadata = Refusal("cloud metadata and link-local addresses are not allowed")

func (r Rule) ownHost() Refusal {
	return Refusal("this address is the service's own machine; to use it, add the host to " + r.Setting)
}

func (r Rule) noAnswer() Refusal {
	return Refusal("nothing answers on this address; to use it, add the host to " + r.Setting)
}

func (r Rule) notOnList() Refusal { return Refusal("this host is not in " + r.Setting) }

func (r Rule) allowed() []string {
	if r.Allowed == nil {
		return nil
	}
	return r.Allowed()
}

// storeRule is the rule of the URLs registered on a cluster.
var storeRule = Rule{Setting: allowedHostsValue, Allowed: allowedHosts}

var (
	errOwnHost   = storeRule.ownHost()
	errNoAnswer  = storeRule.noAnswer()
	errNotOnList = storeRule.notOnList()
)

var metadataHosts = map[string]bool{"metadata.google.internal": true, "metadata.goog": true, "metadata": true, "instance-data": true}

var (
	// Besides the link-local ranges: AWS's IPv6 metadata address, Alibaba Cloud's metadata address and Azure's platform address.
	metadataNetworks = []netip.Prefix{netip.MustParsePrefix("169.254.0.0/16"), netip.MustParsePrefix("fe80::/10"), netip.MustParsePrefix("fd00:ec2::254/128"), netip.MustParsePrefix("fd20:ce::254/128"), netip.MustParsePrefix("100.100.100.200/32"), netip.MustParsePrefix("168.63.129.16/32")}
	ownHostNetworks  = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128"), netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("::/128")}
	// Multicast, the broadcast address and the prefix routers discard (RFC 6666). Class E, 192.0.0.0/24, 2001:db8::/32 and
	// site-local are not here: a Google Cloud subnet and kubeadm's dual-stack examples use the first three for a cluster, and
	// a network may keep the last as a private range.
	noAnswerNetworks = []netip.Prefix{netip.MustParsePrefix("224.0.0.0/4"), netip.MustParsePrefix("ff00::/8"), netip.MustParsePrefix("255.255.255.255/32"), netip.MustParsePrefix("100::/64")}
	teredo           = netip.MustParsePrefix("2001::/32")
	sixToFour        = netip.MustParsePrefix("2002::/16")
	// IPv6 forms with an IPv4 address in their low 32 bits: NAT64, a site's own NAT64 (RFC 8215, read as its usual /96),
	// IPv4-translated (SIIT) and the old IPv4-compatible one.
	ipv4InLowBits = []netip.Prefix{netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("::ffff:0:0:0/96"), netip.MustParsePrefix("::/96")}
	// A site's own NAT64 prefix (RFC 8215), whose length the address does not say: see siteNAT64Addresses.
	siteNAT64 = netip.MustParsePrefix("64:ff9b:1::/48")
)

func allowedHosts() []string {
	var out []string
	for _, h := range strings.Split(os.Getenv(AllowedHostsEnv), ",") {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" {
			out = append(out, h)
		}
	}
	return out
}

func listed(host string, allowed []string) bool {
	for _, a := range allowed {
		if host == a || (strings.HasPrefix(a, ".") && (host == a[1:] || strings.HasSuffix(host, a))) {
			return true
		}
	}
	return false
}

func normalize(host string) string { return strings.ToLower(strings.TrimSuffix(host, ".")) }

// reached is the address and each IPv4 address its form carries: an IPv6 form reaches that address, and a network of the
// other version never contains it. A public IPv4 address behind NAT64 stays open. Teredo carries two, its server and its
// client, which is stored inverted. ISATAP's interface part is 0:5efe, with the universal and group bits free.
func reached(a netip.Addr) []netip.Addr {
	a = a.Unmap().WithZone("")
	if a.Is4() {
		return []netip.Addr{a}
	}
	b := a.As16()
	isatap := b[8]&^0x03 == 0 && b[9] == 0 && b[10] == 0x5e && b[11] == 0xfe
	switch {
	case teredo.Contains(a):
		return []netip.Addr{a, netip.AddrFrom4([4]byte(b[4:8])), netip.AddrFrom4([4]byte{^b[12], ^b[13], ^b[14], ^b[15]})}
	case sixToFour.Contains(a):
		return []netip.Addr{a, netip.AddrFrom4([4]byte(b[2:6]))}
	case siteNAT64.Contains(a):
		return append([]netip.Addr{a}, siteNAT64Addresses(b)...)
	case isatap || inAny(a, ipv4InLowBits):
		return []netip.Addr{a, netip.AddrFrom4([4]byte(b[12:16]))}
	}
	return []netip.Addr{a}
}

// siteNAT64Addresses is each IPv4 address a site's own NAT64 form can carry. RFC 6052 places it by the prefix's length, /48,
// /56, /64 or /96, with bits 64 to 71 empty and nothing after it, and the address does not say which: every reading that
// fits counts. A first octet of 0 is the empty part of another reading, so it counts only when nothing else does.
func siteNAT64Addresses(b [16]byte) []netip.Addr {
	empty := func(from int) bool {
		for _, c := range b[from:] {
			if c != 0 {
				return false
			}
		}
		return true
	}
	var forms [][4]byte
	if !empty(12) {
		forms = append(forms, [4]byte(b[12:16]))
	}
	if b[8] == 0 {
		if empty(11) {
			forms = append(forms, [4]byte{b[6], b[7], b[9], b[10]})
		}
		if empty(12) {
			forms = append(forms, [4]byte{b[7], b[9], b[10], b[11]})
		}
		if empty(13) {
			forms = append(forms, [4]byte(b[9:13]))
		}
	}
	var out []netip.Addr
	for _, f := range forms {
		if f[0] != 0 {
			out = append(out, netip.AddrFrom4(f))
		}
	}
	if len(out) == 0 {
		return []netip.Addr{netip.AddrFrom4([4]byte(b[12:16]))}
	}
	return out
}

func inAny(a netip.Addr, networks []netip.Prefix) bool {
	for _, n := range networks {
		if n.Contains(a) {
			return true
		}
	}
	return false
}

func in(a netip.Addr, networks []netip.Prefix) bool {
	for _, r := range reached(a) {
		if inAny(r, networks) {
			return true
		}
	}
	return false
}

// CheckURL says whether a store may be called at raw, going by its host as written. What a name resolves to is checked
// when it is dialled: at save time the name may not resolve yet from where this runs.
func CheckURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return err
	}
	return storeRule.CheckHost(u.Hostname())
}

// CheckHost is the rule for a host as written, without port or brackets.
func (r Rule) CheckHost(host string) error {
	host = normalize(host)
	addr, addrErr := netip.ParseAddr(host)
	if metadataHosts[host] || (addrErr == nil && in(addr, metadataNetworks)) {
		return errMetadata
	}
	if r.Installer {
		return nil
	}
	allowed := r.allowed()
	if listed(host, allowed) {
		return nil
	}
	if len(allowed) > 0 {
		return r.notOnList()
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || (addrErr == nil && in(addr, ownHostNetworks)) {
		return r.ownHost()
	}
	if addrErr == nil && in(addr, noAnswerNetworks) {
		return r.noAnswer()
	}
	return nil
}

// checkDialled is the same rule for the address a dial reached: hostListed is the operator having vouched for the name.
func checkDialled(address string, hostListed bool) error {
	return storeRule.checkDialled(address, hostListed)
}

func (r Rule) checkDialled(address string, hostListed bool) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return fmt.Errorf("cannot read the address %q: %w", address, err)
	}
	a := ap.Addr()
	switch {
	case in(a, metadataNetworks):
		return errMetadata
	case hostListed:
		return nil
	case in(a, ownHostNetworks):
		return r.ownHost()
	case in(a, noAnswerNetworks):
		return r.noAnswer()
	}
	return nil
}

// Dial connects like a net.Dialer and checks the address a name resolved to before the connection is made.
func (r Rule) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	hostListed := r.Installer || listed(normalize(host), r.allowed())
	d := net.Dialer{
		Timeout:   30 * time.Second,
		KeepAlive: 30 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			return r.checkDialled(address, hostListed)
		},
	}
	return d.DialContext(ctx, network, addr)
}

// dial is Dial under the rule of the registered stores.
func dial(ctx context.Context, network, addr string) (net.Conn, error) {
	return storeRule.Dial(ctx, network, addr)
}

type checkedTransport struct {
	next http.RoundTripper
	rule Rule
}

func (t checkedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if err := t.rule.CheckHost(req.URL.Hostname()); err != nil {
		return nil, err
	}
	return t.next.RoundTrip(req)
}

// stayOnHost follows a registered store's redirects on its own host (http to https, a path behind a proxy) and no
// further: the registered URL is what was checked. A request with something stored for that URL stays on its port too
// (keepStored).
func stayOnHost(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	if !sameHost(req.URL, via[0].URL) {
		return fmt.Errorf("the store redirected to another host (%s); register the address it answers on", req.URL.Hostname())
	}
	return keepStored(req, via, "register the address it answers on")
}

// InstallerRedirect is the CheckRedirect of a client for a store whose URL the installer wrote. With nothing stored for
// the URL it follows as Go's client does; otherwise the request stays on the URL's host and port (keepStored).
func InstallerRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	return keepStored(req, via, "set the store's URL to the address it answers on")
}

// ownHeaders are the headers a client here sets by itself. Any other one on a request was stored with the store's
// address: its authentication or its tenant.
var ownHeaders = map[string]bool{"Accept": true, "Content-Type": true, "User-Agent": true, "Connect-Protocol-Version": true,
	"X-Loki-Response-Encoding-Flags": true}

func storesSomething(first *http.Request) bool {
	if first.URL.User != nil {
		return true
	}
	for name := range first.Header {
		if !ownHeaders[name] {
			return true
		}
	}
	return false
}

// keepStored refuses a redirect that would take what is stored for a URL anywhere but that URL's host and port, or from
// https to http. The one other port it allows is that of http to https on the default ports (80 to 443).
func keepStored(req *http.Request, via []*http.Request, fix string) error {
	first := via[0]
	if !storesSomething(first) {
		return nil
	}
	if via[len(via)-1].URL.Scheme == "https" && req.URL.Scheme == "http" {
		return fmt.Errorf("the store redirected from https to http, which would send its stored headers unencrypted; %s", fix)
	}
	if !sameHost(req.URL, first.URL) {
		return fmt.Errorf("the store redirected to another host (%s), and its stored headers are for %s only; %s", req.URL.Host, first.URL.Host, fix)
	}
	upgrade := first.URL.Scheme == "http" && portOf(first.URL) == "80" && req.URL.Scheme == "https" && portOf(req.URL) == "443"
	if portOf(req.URL) != portOf(first.URL) && !upgrade {
		return fmt.Errorf("the store redirected to another port (%s), and its stored headers are for %s only; %s", req.URL.Host, first.URL.Host, fix)
	}
	return nil
}

func sameHost(a, b *url.URL) bool {
	return asciiLower(strings.TrimSuffix(a.Hostname(), ".")) == asciiLower(strings.TrimSuffix(b.Hostname(), "."))
}

// asciiLower folds ASCII letters only: a letter outside them that folds to an ASCII one names another host.
func asciiLower(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r + ('a' - 'A')
		}
		return r
	}, s)
}

func portOf(u *url.URL) string {
	switch {
	case u.Port() != "":
		return u.Port()
	case u.Scheme == "https":
		return "443"
	}
	return "80"
}

// IdleConnsPerHost is the idle connections a client keeps per store host: Go's default of 2 closes and redials most of
// the connections of a crowd reading one store at once.
const IdleConnsPerHost = 32

// Client is an HTTP client for registered stores. It keeps the default transport's proxy (see the package comment), TLS
// and pool settings.
func Client(timeout time.Duration) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = IdleConnsPerHost
	transport.DialContext = dial
	return &http.Client{Timeout: timeout, Transport: checkedTransport{transport, storeRule}, CheckRedirect: stayOnHost}
}

// ProxyAnswer is the status a proxy refused a tunnel with, without its words.
type ProxyAnswer int

func (p ProxyAnswer) Error() string { return fmt.Sprintf("the proxy answered HTTP %d", int(p)) }

// Transport is the default transport's proxy and pool settings with both checks of the rule. A default transport
// that something replaced with another kind keeps only the check of the host as written.
func (r Rule) Transport() http.RoundTripper {
	next := http.DefaultTransport
	if t, ok := next.(*http.Transport); ok {
		t = t.Clone()
		t.DialContext = r.Dial
		t.OnProxyConnectResponse = func(_ context.Context, _ *url.URL, _ *http.Request, res *http.Response) error {
			if res.StatusCode != http.StatusOK {
				return ProxyAnswer(res.StatusCode)
			}
			return nil
		}
		next = t
	}
	return checkedTransport{next, r}
}

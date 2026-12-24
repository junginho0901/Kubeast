// Package dashboards is a small client of Kubeast's dashboards API (/api/v1/dashboards), for the command line and for
// programs that keep dashboards as files.
//
// A dashboard document travels as the JSON bytes the service wrote: the client never reads it into a struct and writes
// it again, so a pull followed by a push changes no key, no order and no number. Only metadata.id, metadata.name and
// metadata.version are read, to know where a file goes. The key is an API key (kbk_...) sent as a Bearer token; it can
// do what the person who issued it may do on the clusters it was issued for, and no more, so a write needs
// resource.dashboard.write there.
//
// The package uses the standard library alone.
package dashboards

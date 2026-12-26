// Package model is the dashboard document the dashboards module stores and
// serves: a small, typed shape (apiVersion kubeast.io/dashboards/v1alpha1)
// that an LLM can fill and a validator can check. Panels are a map keyed by
// name and placed by the layout, so one panel can change without touching the
// grid. Values the model has no field for are kept in the Ext map of the
// object they came from, so an imported dashboard loses nothing.
package model

import "encoding/json"

const (
	APIVersion = "kubeast.io/dashboards/v1alpha1"
	Kind       = "Dashboard"

	// GridColumns and RowPixels are Grafana's grid units, kept so an imported
	// layout lands on the same cells.
	GridColumns = 24
	RowPixels   = 30

	// MinRefreshSeconds is the shortest auto refresh a dashboard may ask for.
	MinRefreshSeconds = 10
)

// Dashboard is one stored dashboard.
type Dashboard struct {
	APIVersion string   `json:"apiVersion"`
	Kind       string   `json:"kind"`
	Metadata   Metadata `json:"metadata"`
	Spec       Spec     `json:"spec"`
	Source     *Source  `json:"source,omitempty"`
}

type Metadata struct {
	ID          string   `json:"id,omitempty"`
	Name        string   `json:"name"`
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Folder      string   `json:"folder,omitempty"`
	Scope       Scope    `json:"scope"`
	Version     int      `json:"version,omitempty"`
}

// Scope says where the dashboard's queries run. Cluster "*" means the viewer
// picks the cluster through a cluster variable; Namespaces empty means the
// whole cluster.
type Scope struct {
	Cluster    string   `json:"cluster"`
	Namespaces []string `json:"namespaces,omitempty"`
}

type Spec struct {
	Time     TimeRange `json:"time"`
	Refresh  string    `json:"refresh,omitempty"`
	Timezone string    `json:"timezone,omitempty"` // "" = the viewer's default

	// The time picker's settings as Grafana has them: the first day of a week (saturday, sunday, monday; "" is sunday),
	// the month a fiscal year starts (0 January … 11 December), how far behind now a range ends (a duration such as
	// 1m) and whether the picker is hidden.
	WeekStart            string `json:"weekStart,omitempty"`
	FiscalYearStartMonth int    `json:"fiscalYearStartMonth,omitempty"`
	NowDelay             string `json:"nowDelay,omitempty"`
	HideTimePicker       bool   `json:"hideTimePicker,omitempty"`

	CursorSync  string                     `json:"cursorSync,omitempty"`
	Variables   []Variable                 `json:"variables,omitempty"`
	Panels      map[string]Panel           `json:"panels"`
	Layout      Layout                     `json:"layout"`
	Links       []Link                     `json:"links,omitempty"`
	Annotations []Annotation               `json:"annotations,omitempty"`
	Questions   []string                   `json:"questions,omitempty"` // see MaxQuestions
	Ext         map[string]json.RawMessage `json:"ext,omitempty"`
}

type TimeRange struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// Cursor sync modes (Grafana graphTooltip 0, 1, 2).
const (
	CursorSyncNone          = "none"
	CursorSyncShared        = "shared"
	CursorSyncSharedTooltip = "sharedTooltip"
)

type Panel struct {
	Title         string          `json:"title,omitempty"`
	Description   string          `json:"description,omitempty"`
	Kind          string          `json:"kind"`
	Queries       []Query         `json:"queries,omitempty"`
	FieldDefaults FieldConfig     `json:"fieldDefaults,omitempty"`
	Overrides     []Override      `json:"overrides,omitempty"`
	Transforms    []Transform     `json:"transforms,omitempty"`
	Options       json.RawMessage `json:"options,omitempty"`
	Repeat        *Repeat         `json:"repeat,omitempty"`
	Show          *ShowRule       `json:"show,omitempty"`
	// Library links the panel to a library panel: a stored dashboard keeps the link and the panel's kind (and its
	// repeat and show rule, which are the dashboard's own), and a read fills in the library panel's content.
	Library *LibraryRef                `json:"libraryPanel,omitempty"`
	Ext     map[string]json.RawMessage `json:"ext,omitempty"`
}

// LibraryRef is a panel's link to a library panel. Only ID is stored; a read adds the rest (the name, the version, how
// many dashboards use it, or that it is no longer there), which a save ignores.
type LibraryRef struct {
	ID string `json:"id"`
	// UID names the library panel in a file (modules.dashboards.provisioning), before ID; a save does not keep it.
	UID     string `json:"uid,omitempty"`
	Name    string `json:"name,omitempty"`
	Version int    `json:"version,omitempty"`
	Uses    int    `json:"uses,omitempty"`
	Missing bool   `json:"missing,omitempty"`
	// TooLarge: the content is left out of this read, which would pass the size a read of a dashboard fills in.
	TooLarge bool `json:"tooLarge,omitempty"`
	// Cluster is the library panel's, named where it is not the dashboard's (a dashboard of every cluster, or a panel
	// its owner has moved since it was linked): ai-service's MCP server holds each to its own.
	Cluster string `json:"cluster,omitempty"`
}

// Query is one query of a panel. Store names the kind of store; Source names
// which of the cluster's registered stores of that kind it reads (empty: the
// cluster's default store); which cluster it runs on comes from the dashboard
// scope or its cluster variable. Exemplar,
// on a Prometheus query only, asks for its exemplars (Grafana's exemplar
// toggle): the time series panel draws them as points that open their trace,
// where the cluster's signal links are on.
type Query struct {
	RefID    string                     `json:"refId"`
	Store    string                     `json:"store,omitempty"`
	Source   string                     `json:"source,omitempty"`
	Expr     string                     `json:"expr,omitempty"`
	Legend   string                     `json:"legend,omitempty"`
	Instant  bool                       `json:"instant,omitempty"`
	ReadAs   string                     `json:"readAs,omitempty"`
	Exemplar bool                       `json:"exemplar,omitempty"`
	MinStep  string                     `json:"minStep,omitempty"`
	Hide     bool                       `json:"hide,omitempty"`
	Ext      map[string]json.RawMessage `json:"ext,omitempty"`
}

// Stores a query can name.
const (
	StorePrometheus   = "prometheus"
	StoreLoki         = "loki"
	StoreTempo        = "tempo"
	StoreAlertmanager = "alertmanager"
	StoreVictoriaLogs = "victorialogs"
)

type FieldConfig struct {
	Unit        string            `json:"unit,omitempty"`
	Min         *float64          `json:"min,omitempty"`
	Max         *float64          `json:"max,omitempty"`
	Decimals    *int              `json:"decimals,omitempty"`
	DisplayName string            `json:"displayName,omitempty"`
	Color       *Color            `json:"color,omitempty"`
	Thresholds  *Thresholds       `json:"thresholds,omitempty"`
	Mappings    []json.RawMessage `json:"mappings,omitempty"`
	NoValue     string            `json:"noValue,omitempty"`
	Links       []Link            `json:"links,omitempty"`
}

// Color is a theme token, never a fixed colour: each of the console's colour
// modes resolves the token, so a dashboard reads in all of them.
type Color struct {
	Mode  string `json:"mode"`
	Token string `json:"token,omitempty"`
}

type Thresholds struct {
	Mode  string          `json:"mode"`
	Steps []ThresholdStep `json:"steps"`
}

// ThresholdStep starts at Value; the first step has no value (from minus infinity).
type ThresholdStep struct {
	Value *float64 `json:"value,omitempty"`
	Color string   `json:"color"`
}

type Override struct {
	Matcher Matcher                    `json:"matcher"`
	Set     map[string]json.RawMessage `json:"set"`
}

type Matcher struct {
	Kind  string          `json:"kind"`
	Value json.RawMessage `json:"value,omitempty"`
}

// Matcher kinds.
const (
	MatchByName   = "byName"
	MatchByNames  = "byNames" // options {mode: include|exclude, names: [...]}, which Grafana writes when a legend click isolates series
	MatchByRegexp = "byRegexp"
	MatchByType   = "byType"
	MatchByRefID  = "byRefId"
	MatchByValue  = "byValue"
)

type Transform struct {
	ID       string                     `json:"id"`
	Options  json.RawMessage            `json:"options,omitempty"`
	Disabled bool                       `json:"disabled,omitempty"`
	Ext      map[string]json.RawMessage `json:"ext,omitempty"`
}

type Repeat struct {
	Variable  string `json:"variable"`
	Direction string `json:"direction,omitempty"`
	MaxPerRow int    `json:"maxPerRow,omitempty"`
}

type Variable struct {
	Name  string `json:"name"`
	Label string `json:"label,omitempty"`
	Kind  string `json:"kind"`
	Store string `json:"store,omitempty"`
	// Source is Query.Source for what the variable reads of its store: the registered store's name (empty: the default).
	Source     string                     `json:"source,omitempty"`
	Query      *VariableQuery             `json:"query,omitempty"`
	Regex      string                     `json:"regex,omitempty"`
	Sort       int                        `json:"sort,omitempty"`
	Refresh    string                     `json:"refresh,omitempty"`
	Options    []VariableOption           `json:"options,omitempty"`
	Multi      bool                       `json:"multi,omitempty"`
	IncludeAll bool                       `json:"includeAll,omitempty"`
	AllValue   string                     `json:"allValue,omitempty"`
	Current    json.RawMessage            `json:"current,omitempty"`
	Hide       int                        `json:"hide,omitempty"`
	Ext        map[string]json.RawMessage `json:"ext,omitempty"`
	// Library links the variable to a library variable: a stored dashboard keeps the link, the name, the kind, the
	// value picked and hide, and a read fills in the library variable's definition.
	Library *VariableRef `json:"libraryVariable,omitempty"`
}

// VariableRef is a variable's link to a library variable. Only ID is stored; a read adds the rest (the library
// variable's name, its version, how many dashboards use it, or that it is not to be had), which a save ignores.
type VariableRef struct {
	ID string `json:"id"`
	// UID is LibraryRef.UID for a library variable.
	UID     string `json:"uid,omitempty"`
	Name    string `json:"name,omitempty"`
	Version int    `json:"version,omitempty"`
	Uses    int    `json:"uses,omitempty"`
	Missing bool   `json:"missing,omitempty"`
}

// Variable kinds. Cluster is Kubeast's own: the registered clusters that have
// the store, which a Grafana data source variable becomes.
const (
	VarQuery    = "query"
	VarCustom   = "custom"
	VarInterval = "interval"
	VarTextbox  = "textbox"
	VarConstant = "constant"
	VarSwitch   = "switch"
	VarAdhoc    = "adhoc"
	VarGroupBy  = "groupby"
	VarCluster  = "cluster"
	// VarDate is one day: ext.format writes it (default YYYY-MM-DD), ext.timezone says
	// which zone "today" is read in, and current.value holds the day picked as
	// YYYY-MM-DD (none: today).
	VarDate = "date"
)

// VariableQuery is a query variable's source. Fn is the Prometheus helper
// (label_values, label_names, metrics, query_result) or "logql"/"raw".
type VariableQuery struct {
	Fn    string `json:"fn"`
	Expr  string `json:"expr,omitempty"`
	Label string `json:"label,omitempty"`
}

// Variable refresh points.
const (
	RefreshOnLoad      = "load"
	RefreshOnTimeRange = "timeRange"
)

type VariableOption struct {
	Text  string `json:"text"`
	Value string `json:"value"`
}

// Layout places panels on a 24-column grid; rows can fold a group of panels.
//
// Items and Rows keep the cells of every panel, so a viewer that knows nothing
// of tabs or auto grids still draws the dashboard. Auto (the panels above the
// first row), a row's Auto and a row's Tab are what Grafana 13 calls an auto
// grid layout and a tabs layout: the cells stay as the fallback, and a viewer
// that knows them lays the panels out by the settings instead.
type Layout struct {
	Items []LayoutItem `json:"items,omitempty"`
	Rows  []LayoutRow  `json:"rows,omitempty"`
	Auto  *AutoGrid    `json:"auto,omitempty"`
}

// AutoGrid is Grafana's auto grid layout: panels in the order of their cells
// fill columns as wide as ColumnWidth allows, at most MaxColumns of them, each
// row as tall as RowHeight, with no coordinates. Defaults (Grafana v13.4.0
// layout-auto-grid): 3 columns, standard widths and heights, fillScreen off.
type AutoGrid struct {
	MaxColumns      int    `json:"maxColumns,omitempty"`
	ColumnWidthMode string `json:"columnWidthMode,omitempty"`
	ColumnWidth     int    `json:"columnWidth,omitempty"`
	RowHeightMode   string `json:"rowHeightMode,omitempty"`
	RowHeight       int    `json:"rowHeight,omitempty"`
	FillScreen      bool   `json:"fillScreen,omitempty"`
}

// Auto grid modes and limits.
const (
	DefaultAutoColumns = 3
	MaxAutoColumns     = 12
	MaxAutoPixels      = 4000
)

// ShowRule is Grafana's conditional rendering of a panel, row or tab: it is
// shown (or hidden) when all (Match "and", the default) or any (Match "or") of
// its conditions hold. Kinds follow Grafana v13.4.0 conditional-rendering:
// variable (the variable's value against Value), timeRangeSize (the range is
// shorter than Value, a duration such as 6h) and data (the panel has data, or
// has none: HasData).
type ShowRule struct {
	Visibility string          `json:"visibility,omitempty"`
	Match      string          `json:"match,omitempty"`
	Conditions []ShowCondition `json:"conditions"`
}

type ShowCondition struct {
	Kind     string `json:"kind"`
	Variable string `json:"variable,omitempty"`
	Operator string `json:"operator,omitempty"`
	Value    string `json:"value,omitempty"`
	HasData  *bool  `json:"hasData,omitempty"`
}

// Show rule values.
const (
	ShowVisible = "show"
	ShowHidden  = "hide"
	MatchAll    = "and"
	MatchAny    = "or"

	CondVariable      = "variable"
	CondTimeRangeSize = "timeRangeSize"
	CondData          = "data"
)

// MaxSectionVariables is how many variables of its own one row or tab holds at most (each is read while the section is open).
const MaxSectionVariables = 8

// The question chips of a dashboard, a row or a tab: how many one place holds, and how long each is (in characters).
const (
	MaxQuestions      = 5
	MaxQuestionLength = 200
)

// MaxShowConditions is how many conditions one rule holds at most.
const MaxShowConditions = 10

type LayoutItem struct {
	Panel string `json:"panel"`
	X     int    `json:"x"`
	Y     int    `json:"y"`
	W     int    `json:"w"`
	H     int    `json:"h"`
}

type LayoutRow struct {
	Title     string       `json:"title,omitempty"`
	Y         int          `json:"y"`
	Collapsed bool         `json:"collapsed,omitempty"`
	Items     []LayoutItem `json:"items,omitempty"`
	Repeat    string       `json:"repeat,omitempty"`
	// Tab marks a row Grafana 13 draws as a tab: the tab holds this row's panels
	// and every row after it up to the next tab. A run of tabs is one tab bar.
	Tab  bool      `json:"tab,omitempty"`
	Auto *AutoGrid `json:"auto,omitempty"`
	Show *ShowRule `json:"show,omitempty"`
	// Variables are the section's own (Grafana 13 section variables): read, and shown in the section's header, only while
	// the section is open; their names are shared with the dashboard's variables, which they may not repeat.
	Variables []Variable                 `json:"variables,omitempty"`
	Questions []string                   `json:"questions,omitempty"` // a tab row's are the tab's
	Ext       map[string]json.RawMessage `json:"ext,omitempty"`
}

type Link struct {
	Title string `json:"title,omitempty"`
	// URL is the address; a link of Type dashboards names dashboards by Tags and has none.
	URL    string `json:"url,omitempty"`
	NewTab bool   `json:"newTab,omitempty"`
	// Type is "" for a link to an address, or LinkDashboards for a link to the dashboards that carry all of Tags
	// (Grafana's "dashboards" link): AsDropdown lists them in one menu, else each is a link of its own.
	Type       string   `json:"type,omitempty"`
	Tags       []string `json:"tags,omitempty"`
	AsDropdown bool     `json:"asDropdown,omitempty"`
	// KeepTime adds the dashboard's time range to the address, IncludeVars its variables' values.
	KeepTime    bool `json:"keepTime,omitempty"`
	IncludeVars bool `json:"includeVars,omitempty"`
	// OneClick makes a click on a point of a time series or on a row of a table follow this link at once, with no menu.
	// A panel has at most one such link (Grafana's oneClick).
	OneClick bool `json:"oneClick,omitempty"`
}

// LinkDashboards is the Type of a link to the dashboards that carry its tags.
const LinkDashboards = "dashboards"

type Annotation struct {
	Name   string                     `json:"name"`
	Store  string                     `json:"store,omitempty"`
	Expr   string                     `json:"expr,omitempty"`
	Color  string                     `json:"color,omitempty"`
	Enable bool                       `json:"enable"`
	Ext    map[string]json.RawMessage `json:"ext,omitempty"`
}

// Source records where an imported dashboard came from; Raw is the whole
// original document.
type Source struct {
	Kind          string          `json:"kind"`
	SchemaVersion int             `json:"schemaVersion,omitempty"`
	UID           string          `json:"uid,omitempty"`
	Raw           json.RawMessage `json:"raw,omitempty"`
}

// Source kinds: a Grafana classic/v1 dashboard JSON, or a schema v2 resource
// (Grafana 13's default export).
const (
	SourceGrafanaV1 = "grafana-v1"
	SourceGrafanaV2 = "grafana-v2"
)

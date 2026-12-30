package grafana

import (
	"fmt"
	"regexp"
	"strings"
)

// drawnUnits are the units the console converts (frontend/src/utils/units.json); another is written after the number.
var drawnUnits = keys("",
	"none", "string", "short", "sishort", "percent", "percentunit", "humidity", "dB", "candela", "hex0x", "hex", "sci",
	"locale", "pixel", "accMS2", "accFS2", "accG", "degree", "radian", "grad", "arcmin", "arcsec", "areaM2", "areaF2",
	"areaMI2", "acres", "hectares", "flops", "mflops", "gflops", "tflops", "pflops", "eflops", "zflops", "yflops", "ppm",
	"conppb", "congm3", "currencyUSD", "currencyGBP", "currencyEUR", "currencyJPY", "currencyRUB", "currencyUAH",
	"currencyBRL", "currencyDKK", "currencyISK", "currencyNOK", "currencySEK", "currencyCZK", "currencyCHF", "currencyPLN",
	"currencyBTC", "currencymBTC", "currencyμBTC", "currencyZAR", "currencyINR", "currencyKRW", "currencyIDR",
	"currencyPHP", "currencyVND", "currencyTRY", "currencyMYR", "currencyXPF", "currencyBGN", "currencyPYG", "currencyUYU",
	"currencyILS", "bytes", "decbytes", "bits", "decbits", "kbytes", "deckbytes", "mbytes", "decmbytes", "gbytes",
	"decgbytes", "tbytes", "dectbytes", "pbytes", "decpbytes", "pps", "binBps", "Bps", "binbps", "bps", "KiBs", "Kibits",
	"KBs", "Kbits", "MiBs", "Mibits", "MBs", "Mbits", "GiBs", "Gibits", "GBs", "Gbits", "TiBs", "Tibits", "TBs", "Tbits",
	"PiBs", "Pibits", "PBs", "Pbits", "dateTimeAsIso", "dateTimeAsUS", "dateTimeAsLocal", "dateTimeAsSystem",
	"dateTimeFromNow", "watt", "kwatt", "megwatt", "gwatt", "mwatt", "voltamp", "kvoltamp", "watth", "kwatth", "kwattm",
	"mwatth", "amph", "kamph", "mamph", "joule", "ev", "amp", "kamp", "mamp", "volt", "kvolt", "mvolt", "mohm", "ohm",
	"kohm", "Mohm", "farad", "µfarad", "nfarad", "pfarad", "ffarad", "henry", "mhenry", "µhenry", "lumens", "flowgpm",
	"flowcms", "flowcfs", "flowcfm", "litreh", "flowlpm", "flowmlpm", "lux", "forceNm", "forcekNm", "forceN", "forcekN",
	"Hs", "KHs", "MHs", "GHs", "THs", "PHs", "EHs", "massmg", "massg", "masslb", "masskg", "masst", "lengthmm", "lengthcm",
	"lengthin", "lengthft", "lengthm", "lengthkm", "lengthmi", "pressurembar", "pressurebar", "pressurekbar", "pressurepa",
	"pressurehpa", "pressurekpa", "pressurehg", "pressurepsi", "radbq", "radci", "radgy", "radrad", "radsv", "radmsv",
	"radusv", "radrem", "radexpckg", "radr", "radsvh", "rothz", "rotkhz", "rotmhz", "rotghz", "celsius", "fahrenheit",
	"kelvin", "hertz", "ns", "µs", "ms", "s", "m", "h", "d", "dtdurationms", "dtdurations", "dthms", "dtdhms", "timeticks",
	"clockms", "clocks", "cps", "ops", "reqps", "rps", "wps", "iops", "eps", "mps", "recps", "rowsps", "cpm", "opm",
	"reqpm", "rpm", "wpm", "epm", "mpm", "recpm", "rowspm", "velocityms", "velocitykmh", "velocitymph", "velocityknot",
	"mlitre", "litre", "m3", "Nm3", "dm3", "gallons", "bool", "bool_yes_no", "bool_on_off")

// unitPrefixes are the ways a unit is written by hand that the console reads.
var unitPrefixes = []string{"suffix:", "prefix:", "si:", "count:", "time:", "currency:"}

// The parts of a moment.js format and the ones the console writes (frontend/src/utils/momentFormat.ts).
var (
	momentPart    = regexp.MustCompile(`\[[^\[]*\]|Mo|MMMM|MMM|MM|M|Qo|Q|DDDD|DDDo|DDD|Do|DD|D|dddd|ddd|dd|do|d|e|E|Wo|WW|W|wo|ww|w|YYYYYY|YYYYY|YYYY|YY|Y|gggg|gg|GGGG|GG|A|a|HH|H|hh|h|kk|k|mm|m|ss|s|S{1,9}|X|x|zz|z|ZZ|Z|LTS|LT|LLLL|LLL|LL|L|llll|lll|ll|l|.`)
	momentToken   = regexp.MustCompile(`^[MQDdeEWwYgGAaHhkmsSXxzZLl]`)
	momentWritten = keys("MMMM", "MMM", "MM", "M", "DD", "D", "dddd", "ddd", "YYYY", "YY", "A", "a", "HH", "H", "hh", "h", "mm", "m", "ss", "s", "X", "x", "ZZ", "Z")
)

func writesMoment(format string) bool {
	for _, t := range momentPart.FindAllString(format, -1) {
		if momentToken.MatchString(t) && !momentWritten[t] && strings.Trim(t, "S") != "" {
			return false
		}
	}
	return format != ""
}

func (im *importer) unit(u, path string) {
	if format, ok := strings.CutPrefix(u, "time:"); ok && !writesMoment(format) {
		im.adjusted(path, fmt.Sprintf("unit %q holds a part of a date format that is not written: the date is shown as YYYY-MM-DD HH:mm:ss", u))
		return
	}
	if drawnUnits[u] {
		return
	}
	for _, p := range unitPrefixes {
		if strings.HasPrefix(u, p) {
			return
		}
	}
	im.adjusted(path, fmt.Sprintf("unit %q is not one the console knows: the number is shown with those letters after it", u))
}

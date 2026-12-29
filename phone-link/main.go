// Lets the owner's phone reach Bot Studio through Tailscale. It is a Tailscale device of its own that offers
// only Bot Studio, needs no administrator rights and opens no port on this PC.
//
//	phone-link <studio.config.json> <state folder>
package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

// Status is what Bot Studio shows in Settings.
type Status struct {
	State   string `json:"state"` // starting, sign_in, ready, error
	Login   string `json:"login,omitempty"`
	Address string `json:"address,omitempty"`
	Error   string `json:"error,omitempty"`
	At      string `json:"at"`
}

type config struct {
	Port        int  `json:"port"`
	PhoneAccess bool `json:"phoneAccess"`
}

func readConfig(file string) (config, error) {
	c := config{Port: 4780}
	b, err := os.ReadFile(file)
	if err == nil {
		err = json.Unmarshal([]byte(strings.TrimPrefix(string(b), "\ufeff")), &c)
	}
	return c, err
}

// allowed reports whether a device belongs to the person who signed this PC in. Shared and tagged devices do not.
func allowed(owner, caller int64, tagged bool) bool { return owner != 0 && owner == caller && !tagged }

// remoteHost refuses names that Bot Studio would take for the PC itself, where settings can be changed.
func remoteHost(host string) bool {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.ToLower(strings.Trim(host, "[]."))
	ip := net.ParseIP(host)
	return host != "" && host != "localhost" && !strings.HasSuffix(host, ".localhost") && (ip == nil || !(ip.IsLoopback() || ip.IsUnspecified()))
}

func proxy(port func() int) http.Handler {
	return &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(&url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(port())})
			r.Out.Host = r.In.Host // Bot Studio compares it with the page's origin
			r.SetXForwarded()
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "Bot Studio is not running on the PC.", http.StatusBadGateway)
		},
	}
}

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: phone-link <studio.config.json> <state folder>")
	}
	file, dir := os.Args[1], os.Args[2]
	if err := os.MkdirAll(dir, 0o700); err != nil {
		log.Fatal(err)
	}
	// Only one may use the state folder. A second one waits until the first has ended.
	for {
		if l, err := net.Listen("tcp", "127.0.0.1:47809"); err == nil {
			defer l.Close()
			break
		}
		time.Sleep(3 * time.Second)
	}
	statusFile := filepath.Join(dir, "status.json")
	report := func(s Status) {
		s.At = time.Now().UTC().Format(time.RFC3339)
		b, _ := json.Marshal(s)
		if os.WriteFile(statusFile+".tmp", b, 0o600) == nil {
			_ = os.Rename(statusFile+".tmp", statusFile)
		}
	}
	port := func() int { c, _ := readConfig(file); return c.Port }
	go func() { // turned off in Settings
		for range time.Tick(3 * time.Second) {
			if c, err := readConfig(file); err == nil && !c.PhoneAccess {
				_ = os.Remove(statusFile)
				os.Exit(0)
			}
		}
	}()

	report(Status{State: "starting"})
	srv := &tsnet.Server{Hostname: "bot-studio", Dir: filepath.Join(dir, "tailscale"), Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {}}
	defer srv.Close()
	fail := func(err error) { report(Status{State: "error", Error: err.Error()}); log.Fatal(err) }
	if err := srv.Start(); err != nil {
		fail(err)
	}
	lc, err := srv.LocalClient()
	if err != nil {
		fail(err)
	}
	ln, err := srv.Listen("tcp", ":80")
	if err != nil {
		fail(err)
	}
	pass := proxy(port)
	web := &http.Server{ReadHeaderTimeout: 20 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		who, err := lc.WhoIs(r.Context(), r.RemoteAddr)
		st, err2 := lc.StatusWithoutPeers(r.Context())
		if err != nil || err2 != nil || st.Self == nil || who.Node == nil || !allowed(int64(st.Self.UserID), int64(who.Node.User), who.Node.IsTagged()) {
			http.Error(w, "Only the owner's own devices can open Bot Studio.", http.StatusForbidden)
			return
		}
		if !remoteHost(r.Host) {
			http.Error(w, "Use the address shown in Settings.", http.StatusForbidden)
			return
		}
		pass.ServeHTTP(w, r)
	})}
	go func() { fail(web.Serve(ln)) }()

	for ; ; time.Sleep(2 * time.Second) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		st, err := lc.StatusWithoutPeers(ctx)
		cancel()
		switch {
		case err != nil:
			report(Status{State: "error", Error: err.Error()})
		case st.BackendState == ipn.Running.String() && st.Self != nil:
			report(Status{State: "ready", Address: strings.TrimSuffix(st.Self.DNSName, ".")})
		case st.AuthURL != "":
			report(Status{State: "sign_in", Login: st.AuthURL})
		case st.BackendState == ipn.NeedsMachineAuth.String():
			report(Status{State: "error", Error: "Approve this device in the Tailscale admin page."})
		default:
			report(Status{State: "starting"})
		}
	}
}

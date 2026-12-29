package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
)

func TestOnlyTheOwnersDevices(t *testing.T) {
	if !allowed(7, 7, false) || allowed(7, 8, false) || allowed(7, 7, true) || allowed(0, 0, false) {
		t.Fatal("wrong device let in or kept out")
	}
}

func TestNobodyPosesAsThePC(t *testing.T) {
	for host, want := range map[string]bool{"bot-studio.tail1.ts.net": true, "bot-studio": true, "100.64.1.2:80": true, "localhost": false, "LOCALHOST:4780": false, "localhost.": false, "x.localhost": false, "127.0.0.1:4780": false, "[::1]:80": false, "[::1]": false, "0.0.0.0": false, "": false} {
		if remoteHost(host) != want {
			t.Errorf("%q: want %v", host, want)
		}
	}
}

func TestProxyKeepsTheHost(t *testing.T) {
	studio := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, r.Host+" "+r.URL.Path) }))
	defer studio.Close()
	u, _ := url.Parse(studio.URL)
	port, _ := strconv.Atoi(u.Port())
	w := httptest.NewRecorder()
	proxy(func() int { return port }).ServeHTTP(w, httptest.NewRequest("GET", "http://bot-studio.tail1.ts.net/api/session", nil))
	if w.Body.String() != "bot-studio.tail1.ts.net /api/session" {
		t.Fatal(w.Body.String())
	}
}

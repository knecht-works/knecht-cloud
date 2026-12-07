package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"
)

const (
	// Below supervisord's 10s stopwaitsecs so SIGKILL fires before supervisord kills us.
	stopGrace = 5 * time.Second
	// Below ddev's startsecs=3 so supervisord still counts a fast crash as a failed start.
	crashBackoff = 2 * time.Second
)

func main() {
	args := os.Args[1:]
	if len(args) > 0 && args[0] == "--" {
		args = args[1:]
	}
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: knecht-run <command> [args...]")
		os.Exit(2)
	}

	setChildSubreaper()

	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)

	select {
	case <-sigCh:
		os.Exit(0)
	default:
	}

	cmd := exec.Command(args[0], args[1:]...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	startedAt := time.Now()
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if sleepOrStop(crashBackoff, sigCh) {
			os.Exit(0)
		}
		os.Exit(1)
	}

	pgid := cmd.Process.Pid
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()

	var waitErr error
	stopped := false
	var killTimer *time.Timer

	select {
	case <-sigCh:
		stopped = true
		_ = syscall.Kill(-pgid, syscall.SIGTERM)
		killTimer = startKillTimer(pgid, stopGrace)
		waitErr = <-done
	case waitErr = <-done:
		_ = syscall.Kill(-pgid, syscall.SIGTERM)
		killTimer = startKillTimer(pgid, stopGrace)
	}

	// Signal any descendant that left the process group (e.g. via setsid) without double-signaling -pgid.
	signalReparented(pgid, syscall.SIGTERM)
	waitDescendants(pgid)
	killTimer.Stop()

	if stopped {
		os.Exit(0)
	}

	code := exitCode(waitErr)
	if code != 0 {
		if remaining := crashBackoff - time.Since(startedAt); remaining > 0 {
			if sleepOrStop(remaining, sigCh) {
				os.Exit(0)
			}
		}
	}
	os.Exit(code)
}

func startKillTimer(pgid int, grace time.Duration) *time.Timer {
	return time.AfterFunc(grace, func() {
		_ = syscall.Kill(-pgid, syscall.SIGKILL)
		signalReparented(pgid, syscall.SIGKILL)
	})
}

func sleepOrStop(d time.Duration, sigCh <-chan os.Signal) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-sigCh:
		return true
	case <-timer.C:
		return false
	}
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok {
			if ws.Signaled() {
				return 128 + int(ws.Signal())
			}
			return ws.ExitStatus()
		}
	}
	return 1
}

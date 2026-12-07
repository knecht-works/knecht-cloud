//go:build !linux

package main

import (
	"syscall"
	"time"
)

func setChildSubreaper() {}

func signalReparented(int, syscall.Signal) {}

func waitDescendants(pgid int) {
	for {
		reapNonBlocking()
		if err := syscall.Kill(-pgid, 0); err == syscall.ESRCH {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func reapNonBlocking() {
	for {
		var ws syscall.WaitStatus
		pid, err := syscall.Wait4(-1, &ws, syscall.WNOHANG, nil)
		if pid <= 0 || err != nil {
			return
		}
	}
}

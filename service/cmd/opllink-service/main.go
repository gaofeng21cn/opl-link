package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"time"

	service "github.com/gaofeng21cn/opl-link/service"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg, err := service.LoadConfigFromEnv()
	if err != nil {
		logger.Error("configuration rejected", "error", err)
		os.Exit(1)
	}
	db, err := service.OpenDB(context.Background(), cfg.DBPath)
	if err != nil {
		logger.Error("database unavailable", "error", err)
		os.Exit(1)
	}
	defer db.Close()
	provider := service.NewTencentProvider(cfg.Tencent)
	broker, err := service.NewBroker(db, cfg, provider)
	if err != nil {
		logger.Error("broker unavailable", "error", err)
		os.Exit(1)
	}
	handler, err := service.NewHTTPServer(broker, cfg.OperatorToken)
	if err != nil {
		logger.Error("http server unavailable", "error", err)
		os.Exit(1)
	}
	server := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	logger.Info("opl link service listening", "addr", cfg.ListenAddr, "provider", service.ProviderName, "provider_configured", broker.ProviderReady())
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("http server stopped", "error", err)
		os.Exit(1)
	}
}

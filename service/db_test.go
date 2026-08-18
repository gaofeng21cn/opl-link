package service

import (
	"context"
	"testing"
)

func TestOpenDBMemorySchemaIsSharedAcrossConnections(t *testing.T) {
	db, err := OpenDB(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(2)

	conn, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	var migrationCount int
	if err := db.QueryRow(`SELECT COUNT(1) FROM schema_migrations`).Scan(&migrationCount); err != nil {
		t.Fatalf("schema is not available on a second connection: %v", err)
	}
	if migrationCount == 0 {
		t.Fatal("memory database has no applied migrations")
	}
}

// Go's conformance kit, the published one, for layer 7. A module of its own, so that the judge keeps its one dependency.
module github.com/voqalize/voqalize-node/parity/gokit

go 1.26.0

tool github.com/voqalize/voqalize-go/cmd/voqalize

require (
	github.com/coder/websocket v1.8.16 // indirect
	github.com/voqalize/voqalize-go v0.4.0 // indirect
	google.golang.org/protobuf v1.36.12 // indirect
)

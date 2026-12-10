# 3scrow — Cardano + Midnight stablecoin escrow protocol
# Scaffolded with cardano-init v0.6.1 and built on ContractsLibrary v0.2.0.

default:
    @just --list

# --- On-chain (Aiken / Plutus V3) ---
build-on-chain:
    @echo '{{BOLD + CYAN}}▶ on-chain · building · Aiken{{NORMAL}}'
    @just -f on-chain/Justfile build

test-on-chain:
    @echo '{{BOLD + CYAN}}▶ on-chain · testing · Aiken{{NORMAL}}'
    @just -f on-chain/Justfile test

# --- Midnight (Compact 0.28 / ZK privacy sidecar) ---
build-midnight:
    @echo '{{BOLD + CYAN}}▶ midnight · building · Compact + TypeScript{{NORMAL}}'
    @just -f midnight/Justfile build

test-midnight:
    @echo '{{BOLD + CYAN}}▶ midnight · testing · Compact runtime + Vitest{{NORMAL}}'
    @just -f midnight/Justfile test

# --- Off-chain (MeshJS v2 + ContractsLibrary v0.2.0) ---
build-off-chain:
    @echo '{{BOLD + CYAN}}▶ off-chain · building · MeshJS{{NORMAL}}'
    @just -f off-chain/Justfile build

test-off-chain:
    @echo '{{BOLD + CYAN}}▶ off-chain · testing · MeshJS{{NORMAL}}'
    @just -f off-chain/Justfile test

# --- Frontend (React + Vite Preprod dApp) ---
build-frontend:
    @echo '{{BOLD + CYAN}}▶ frontend · building · Vite{{NORMAL}}'
    @just -f frontend/Justfile build

test-frontend:
    @echo '{{BOLD + CYAN}}▶ frontend · testing · Vitest{{NORMAL}}'
    @just -f frontend/Justfile test

# Start the Preprod frontend with one command (`just frontend`).
frontend: build-on-chain build-midnight build-off-chain
    @echo '{{BOLD + CYAN}}▶ frontend · starting · Cardano Preprod UI{{NORMAL}}'
    @just -f frontend/Justfile dev

# Deploy all 3scrow contracts to Cardano Preprod (idempotent) and sync manifest to frontend.
deploy-preprod: build-on-chain build-midnight build-off-chain
    @echo '{{BOLD + CYAN}}▶ off-chain · deploying · Cardano Preprod{{NORMAL}}'
    @just -f off-chain/Justfile deploy-preprod
    @if [ -f off-chain/deployments/preprod.json ]; then \
        cp off-chain/deployments/preprod.json frontend/public/preprod.deployment.json; \
        echo '{{BOLD + GREEN}}✓ Synced deployments/preprod.json -> frontend/public/preprod.deployment.json{{NORMAL}}'; \
    fi

# --- Devnet (Yaci DevKit E2E integration) ---
test-integration:
    @echo '{{BOLD + CYAN}}▶ devnet · integration test · Yaci DevKit{{NORMAL}}'
    @just -f devnet/Justfile test

# --- Aggregate tasks ---
build: build-on-chain build-midnight build-off-chain build-frontend
    @echo '{{BOLD + GREEN}}✓ Build complete{{NORMAL}}'

test: build-on-chain test-on-chain build-midnight test-midnight build-off-chain test-off-chain test-frontend test-integration
    @echo '{{BOLD + BLACK + BG_GREEN}}  ✓  All tests passed  {{NORMAL}}'

clean:
    just -f on-chain/Justfile clean
    just -f midnight/Justfile clean
    just -f off-chain/Justfile clean
    just -f frontend/Justfile clean
    just -f devnet/Justfile clean
    rm -f blueprint/plutus.json
    @echo '{{BOLD + GREEN}}✓ Clean complete{{NORMAL}}'

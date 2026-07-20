# Self-Evolving Property Operations Agent

This project is a high-fidelity, production-ready prototype built for the 2026 Applied AI Hackathon.
It is an intelligent, self-evolving customer support system for property management.

The architecture is fully separated into a **FastAPI** backend and a **React + Vite** frontend.

---

## 🏗️ Architecture

```
.
├── backend/          # FastAPI, WebSockets, Ollama integration, Stripe payments
└── frontend/         # React 19, Vite, Tailwind CSS v4, Lucide React
```

- **Backend**: Python (FastAPI). Uses WebSockets to receive tenant queries in real-time, routes them via Ollama (qwen3.5:9b) against active skills, and dynamically generates new skills when unresolved issues pile up. Includes specialist dispatch system with Stripe payment integration.
- **Frontend**: React (Vite). A beautiful, dark-mode SPA styled with Tailwind CSS v4, featuring a Tenant Simulator and a Manager Dashboard with glassmorphism effects and animations.

---

## 🚀 Getting Started

To run the full application, you need to start both the backend and frontend servers in separate terminal windows.

### Prerequisites

- **Ollama**: Install and run Ollama locally with the qwen3.5:9b model
  ```bash
  # Install Ollama from https://ollama.ai
  # Pull the required model
  ollama pull qwen3.5:9b
  # Start Ollama server (usually runs on port 11434)
  ollama serve
  ```

- **Stripe Account**: For payment processing (optional - can be disabled)

### 1. Start the Backend

The backend uses `poetry` for dependency management.

```bash
cd backend

# Install dependencies
poetry install

# Configure environment variables (edit .env file or set environment variables)
# Required:
# - OLLAMA_API_URL (default: http://localhost:11434/api/chat)
# - OLLAMA_MODEL (default: qwen3.5:9b)
# - DB_PATH (default: theo_ry.db)
# Optional (for Stripe payments):
# - STRIPE_SECRET_KEY
# - STRIPE_WEBHOOK_SECRET
# - STRIPE_SUCCESS_URL
# - STRIPE_CANCEL_URL

# Run the FastAPI server
poetry run uvicorn main:app --reload --port 8000
```
*The API will be available at http://localhost:8000*

### 2. Start the Frontend

The frontend uses standard `npm`.

```bash
cd frontend

# Install dependencies
npm install

# Start the development server
npm run dev
```
*The UI will be available at http://localhost:5173*

---

## � Workflow

### Tenant Query Processing

1. **Tenant submits query** via WebSocket connection from the frontend
2. **Skill matching**: System searches active skills in the database for a match
3. **Response generation**:
   - If a matching skill is found → AI responds using the skill's response script
   - If no match found → Query is added to the unresolved pool
4. **Specialist dispatch** (if required):
   - System identifies the appropriate specialist category
   - Creates a job with pricing based on specialist type
   - Initiates Stripe checkout for payment
   - After successful payment, assigns specialist and notifies them

### Self-Evolving Skill Generation

1. **Pool accumulation**: Unresolved queries are stored in the database
2. **Threshold reached**: When `POOL_THRESHOLD` (default: 3) queries accumulate
3. **Manager triggers analysis**: Manager clicks "Intelligent Analysis" in the dashboard
4. **AI clustering**: Ollama analyzes the unresolved queries and:
   - Identifies patterns and common themes
   - Groups similar issues together
   - Generates a new Skill Profile with:
     - Issue description
     - AI response script
     - Recommended specialist category (if applicable)
5. **Skill approval**: Manager reviews and approves the generated skill
6. **Deployment**: Skill becomes active and can handle future similar queries
7. **Confetti celebration** 🎉

### Specialist Payout Flow

1. **Job completion**: Specialist completes the job and it's marked as COMPLETED
2. **Manual payout trigger**: Call `POST /api/v1/jobs/{job_id}/payout` to initiate payout
3. **Stripe Connect payout**: System transfers 90% of payment to specialist's connected Stripe account
4. **Payout tracking**: Job record updated with payout_id, payout_status, and payout_amount_eur
5. **Platform fee**: 10% retained as platform fee

**Prerequisites for payouts:**
- Specialist must have a Stripe Connect account linked
- Use `POST /api/v1/specialists/{specialist_id}/connect-account` to link account
- Set `STRIPE_CONNECT_SECRET_KEY` in environment variables

### Database Schema

- **skills**: Active and pending AI response skills
- **specialists**: Available specialists by category
- **jobs**: Dispatched specialist jobs with payment status
- **unresolved_pool**: Accumulated queries for analysis

---

## �🛠️ Features

- **Real-Time Tenant Simulator**: Connects to the backend via WebSocket to instantly resolve known property issues (e.g., Boiler errors).
- **Intelligent Handover**: If a query is unknown, the AI politely initiates a handover and saves the log to the pool.
- **Specialist Dispatch System**: When issues require human intervention, the system dispatches appropriate specialists (plumber, electrician, HVAC technician, etc.) with Stripe-powered payment processing.
- **Self-Evolving Automation**: Once 3 unresolved queries accumulate (configurable via POOL_THRESHOLD), managers can trigger "Intelligent Analysis". Ollama clusters the issues and automatically drafts a new Skill Profile (Issue Description + AI Response Script).
- **One-Click Deployment**: Managers can instantly approve the newly generated AI skill to deploy it into production, accompanied by a satisfying Confetti celebration! 🎉
- **Database Persistence**: SQLite database with WAL mode for skills, specialists, jobs, and unresolved query pool.
- **Specialist Categories**: Pre-configured specialist types with pricing (Plumber €89, Electrician €99, Elevator Technician €149, Locksmith €69, HVAC €119, General Maintenance €59).

---

## 🔧 Configuration

Environment variables (in `.env` file):

- `OLLAMA_API_URL`: Ollama API endpoint (default: `http://localhost:11434/api/chat`)
- `OLLAMA_MODEL`: Model to use (default: `qwen3.5:9b`)
- `DB_PATH`: SQLite database path (default: `theo_ry.db`)
- `POOL_THRESHOLD`: Number of unresolved queries before analysis is triggered (default: `3`)
- `POOL_MAX_SIZE`: Maximum size of unresolved query pool (default: `200`)
- `OLLAMA_TIMEOUT_ROUTE`: Timeout for routing queries in seconds (default: `30`)
- `OLLAMA_TIMEOUT_ANALYZE`: Timeout for analysis in seconds (default: `90`)
- `STRIPE_SECRET_KEY`: Stripe secret key for payments (optional)
- `STRIPE_WEBHOOK_SECRET`: Stripe webhook secret (optional)
- `STRIPE_SUCCESS_URL`: Redirect URL after successful payment (default: `http://localhost:5173/success`)
- `STRIPE_CANCEL_URL`: Redirect URL after cancelled payment (default: `http://localhost:5173/cancel`)
# theo-ry

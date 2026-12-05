import random
from datetime import datetime, timedelta, timezone

import altair as alt
import pandas as pd
import streamlit as st

st.set_page_config(page_title="SENTINEL TWIN", page_icon="🛡️", layout="wide")

IST = timezone(timedelta(hours=5, minutes=30))
PAGES = ["Overview", "Live Monitoring", "Digital Twin",
         "AI Investigation", "Recovery Simulator", "Incident History"]

# ---------- Dark navy design ----------
st.markdown("""
<style>
.stApp, [data-testid="stHeader"] {background:#0a1128; color:#e6ecff;}
[data-testid="stSidebar"] {background:#0f1a3a;}
h1, h2, h3, p, label, [data-testid="stSidebar"] * {color:#e6ecff !important;}
.card {background:#14224a; border:1px solid #263a73; border-radius:12px;
       padding:18px; margin-bottom:12px;}
.card .label {color:#9fb0dd; font-size:14px;}
.card .value {font-size:36px; font-weight:700;}
table.grid {width:100%; border-collapse:collapse; background:#14224a;}
table.grid th, table.grid td {border:1px solid #263a73; padding:8px 12px;
                              text-align:left; color:#e6ecff;}
.stButton button {background:#2952cc; border:1px solid #5b7cff;}
.stButton button:hover {background:#3763e6; border-color:#ffffff;}
</style>
""", unsafe_allow_html=True)


# ---------- Demo data ----------
def now_text():
    return datetime.now(IST).strftime("%d %b, %H:%M:%S")


def create_demo_data():
    names = ["web-01", "web-02", "api-01", "api-02",
             "db-01", "db-02", "cache-01", "worker-01"]
    servers = [{"Server": n, "Status": "Healthy",
                "CPU %": random.randint(20, 55),
                "Memory %": random.randint(30, 65)} for n in names]
    servers[6].update({"Status": "Warning", "CPU %": 76, "Memory %": 82})

    times = [(datetime.now(IST) - timedelta(minutes=m)).strftime("%H:%M")
             for m in range(29, -1, -1)]
    history = pd.DataFrame({
        "Time": times,
        "CPU %": [random.randint(32, 48) for _ in times],
        "Memory %": [random.randint(50, 62) for _ in times],
    })

    incidents = [{"Time": now_text(), "Server": "cache-01",
                  "Severity": "Warning", "Description": "High memory usage"}]

    st.session_state.servers = servers
    st.session_state.history = history
    st.session_state.incidents = incidents


def add_reading():
    """Add the newest average CPU and memory to the charts."""
    servers = st.session_state.servers
    new_row = pd.DataFrame([{
        "Time": datetime.now(IST).strftime("%H:%M:%S"),
        "CPU %": sum(s["CPU %"] for s in servers) / len(servers),
        "Memory %": sum(s["Memory %"] for s in servers) / len(servers),
    }])
    st.session_state.history = pd.concat(
        [st.session_state.history, new_row], ignore_index=True).tail(30)


def simulate_failure():
    working = [s for s in st.session_state.servers if s["Status"] != "Critical"]
    if not working:
        st.session_state.message = "All servers are already critical. Press Reset."
        return
    server = random.choice(working)
    problem, cpu, memory = random.choice([
        ("CPU overload", 99, 70),
        ("Memory leak", 65, 98),
        ("Service crashed and is not responding", 0, 0),
    ])
    server.update({"Status": "Critical", "CPU %": cpu, "Memory %": memory})
    st.session_state.incidents.insert(0, {
        "Time": now_text(), "Server": server["Server"],
        "Severity": "Critical", "Description": problem})
    add_reading()
    st.session_state.message = f"Failure simulated on {server['Server']}: {problem}"


if "servers" not in st.session_state:
    create_demo_data()


# ---------- Building blocks ----------
def metric_card(column, label, value, color):
    column.markdown(
        f'<div class="card"><div class="label">{label}</div>'
        f'<div class="value" style="color:{color}">{value}</div></div>',
        unsafe_allow_html=True)


def show_table(rows):
    html = pd.DataFrame(rows).to_html(index=False, classes="grid", border=0)
    st.markdown(html, unsafe_allow_html=True)


def line_chart(column_name, color):
    data = st.session_state.history
    chart = (
        alt.Chart(data)
        .mark_line(color=color, strokeWidth=3, point=True)
        .encode(
            x=alt.X("Time:N", sort=None, title="Time (IST)"),
            y=alt.Y(f"{column_name}:Q", scale=alt.Scale(domain=[0, 100])),
        )
        .properties(height=260, background="#14224a")
        .configure_axis(labelColor="#c8d4ff", titleColor="#c8d4ff",
                        gridColor="#263a73")
        .configure_view(strokeWidth=0)
    )
    st.altair_chart(chart, theme=None, width="stretch")


def charts():
    left, right = st.columns(2)
    with left:
        st.subheader("Average CPU usage")
        line_chart("CPU %", "#4cc9f0")
    with right:
        st.subheader("Average memory usage")
        line_chart("Memory %", "#b794ff")


# ---------- Sidebar ----------
st.sidebar.title("🛡️ Sentinel Twin")
page = st.sidebar.radio("Navigation", PAGES)
st.sidebar.divider()
st.sidebar.caption("Demo mode: all data is simulated.")

st.title("SENTINEL TWIN – AI Operations Command Center")


# ---------- Pages ----------
if page == "Overview":
    left, right, _ = st.columns([2, 2, 4])
    left.button("⚠️ Simulate server failure", on_click=simulate_failure)
    right.button("🔄 Reset demo", on_click=create_demo_data)

    if "message" in st.session_state:
        st.warning(st.session_state.pop("message"))

    statuses = [s["Status"] for s in st.session_state.servers]
    c1, c2, c3, c4 = st.columns(4)
    metric_card(c1, "Total Servers", len(statuses), "#ffffff")
    metric_card(c2, "Healthy", statuses.count("Healthy"), "#3ddc97")
    metric_card(c3, "Warning", statuses.count("Warning"), "#ffc857")
    metric_card(c4, "Critical", statuses.count("Critical"), "#ff5c6c")

    charts()

    st.subheader("Recent incidents")
    show_table(st.session_state.incidents[:5])

elif page == "Live Monitoring":
    st.header("Live Monitoring")
    st.caption("Sample readings for each server. Not connected to real servers.")
    show_table(st.session_state.servers)
    charts()

elif page == "Incident History":
    st.header("Incident History")
    st.caption("Kept only for this browser session for now.")
    show_table(st.session_state.incidents)

else:
    st.header(page)
    st.info("This section is not built yet. We will add it in a later stage.")

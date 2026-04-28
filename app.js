// 재활용 수거 배차 최적화 MVP
// 핵심 알고리즘: Regret-2 Cheapest Insertion + Time Window/Capacity Feasibility + 2-opt local improvement

const STORAGE_KEY = "recycle-routing-mvp-state-v1";
const CHANGWON_CITY_HALL = { id: "depot", name: "창원시청 기준 차고지", lat: 35.2279, lng: 128.6810 };
const ROUTE_COLORS = ["#2563eb", "#16a34a", "#f97316", "#7c3aed", "#dc2626", "#0891b2", "#4f46e5", "#65a30d"];

const state = loadState() || {
  depot: { ...CHANGWON_CITY_HALL },
  points: [],
  vehicles: [],
  lastResult: null,
};

let setDepotMode = false;
let depotMarker = null;
let tempMarker = null;
const pointMarkers = new Map();
let routeLayers = [];
let mapResizeFrame = null;

const map = L.map("map").setView([state.depot.lat, state.depot.lng], 12);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap contributors",
}).addTo(map);

const els = {
  setDepotModeBtn: document.getElementById("setDepotModeBtn"),
  depotInfo: document.getElementById("depotInfo"),
  searchInput: document.getElementById("searchInput"),
  searchBtn: document.getElementById("searchBtn"),
  searchResults: document.getElementById("searchResults"),
  pointForm: document.getElementById("pointForm"),
  editingPointId: document.getElementById("editingPointId"),
  draftLat: document.getElementById("draftLat"),
  draftLng: document.getElementById("draftLng"),
  draftCoordLabel: document.getElementById("draftCoordLabel"),
  pointName: document.getElementById("pointName"),
  pointVolume: document.getElementById("pointVolume"),
  pointServiceMin: document.getElementById("pointServiceMin"),
  pointTwStart: document.getElementById("pointTwStart"),
  pointTwEnd: document.getElementById("pointTwEnd"),
  clearPointFormBtn: document.getElementById("clearPointFormBtn"),
  pointsList: document.getElementById("pointsList"),
  pointCountBadge: document.getElementById("pointCountBadge"),
  vehicleForm: document.getElementById("vehicleForm"),
  vehicleName: document.getElementById("vehicleName"),
  vehicleCapacity: document.getElementById("vehicleCapacity"),
  vehicleSpeed: document.getElementById("vehicleSpeed"),
  vehicleStart: document.getElementById("vehicleStart"),
  vehicleEnd: document.getElementById("vehicleEnd"),
  vehiclesList: document.getElementById("vehiclesList"),
  vehicleCountBadge: document.getElementById("vehicleCountBadge"),
  detourFactor: document.getElementById("detourFactor"),
  optimizeBtn: document.getElementById("optimizeBtn"),
  loadDemoBtn: document.getElementById("loadDemoBtn"),
  resetBtn: document.getElementById("resetBtn"),
  results: document.getElementById("results"),
  downloadCsvBtn: document.getElementById("downloadCsvBtn"),
  toast: document.getElementById("toast"),
};

init();

function init() {
  renderAll();
  bindEvents();
  scheduleMapResize();
}

function bindEvents() {
  window.addEventListener("resize", scheduleMapResize);

  map.on("click", (e) => {
    if (setDepotMode) {
      state.depot = { id: "depot", name: "차고지", lat: e.latlng.lat, lng: e.latlng.lng };
      setDepotMode = false;
      els.setDepotModeBtn.textContent = "지도 클릭으로 설정";
      state.lastResult = null;
      saveAndRender();
      showToast("차고지를 변경했습니다.");
      return;
    }
    preparePointDraft(e.latlng.lat, e.latlng.lng, `수거지 ${state.points.length + 1}`);
  });

  els.setDepotModeBtn.addEventListener("click", () => {
    setDepotMode = !setDepotMode;
    els.setDepotModeBtn.textContent = setDepotMode ? "차고지 설정 중..." : "지도 클릭으로 설정";
    showToast(setDepotMode ? "지도에서 차고지 위치를 클릭하세요." : "차고지 설정을 취소했습니다.");
  });

  els.searchBtn.addEventListener("click", searchPlaces);
  els.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      searchPlaces();
    }
  });

  els.pointForm.addEventListener("submit", (e) => {
    e.preventDefault();
    savePointFromForm();
  });
  els.clearPointFormBtn.addEventListener("click", clearPointForm);

  els.vehicleForm.addEventListener("submit", (e) => {
    e.preventDefault();
    addVehicleFromForm();
  });

  els.optimizeBtn.addEventListener("click", runOptimization);
  els.loadDemoBtn.addEventListener("click", loadDemoData);
  els.resetBtn.addEventListener("click", resetAll);
  els.downloadCsvBtn.addEventListener("click", downloadCsv);
}

async function searchPlaces() {
  const q = els.searchInput.value.trim();
  if (!q) return showToast("검색어를 입력하세요.");
  els.searchResults.innerHTML = `<div class="muted">검색 중...</div>`;

  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "5");
    url.searchParams.set("countrycodes", "kr");
    url.searchParams.set("q", q);

    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(`검색 실패: ${res.status}`);
    const items = await res.json();

    if (!items.length) {
      els.searchResults.innerHTML = `<div class="muted">검색 결과가 없습니다.</div>`;
      return;
    }

    els.searchResults.innerHTML = items.map((item, idx) => `
      <button type="button" class="search-item" data-index="${idx}">
        ${escapeHtml(item.display_name)}
      </button>
    `).join("");

    els.searchResults.querySelectorAll(".search-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = items[Number(btn.dataset.index)];
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        map.setView([lat, lng], 16);
        preparePointDraft(lat, lng, shortName(item.display_name));
        els.searchResults.innerHTML = "";
      });
    });
  } catch (err) {
    console.error(err);
    els.searchResults.innerHTML = `<div class="muted">검색에 실패했습니다. 지도 클릭으로 등록해보세요.</div>`;
  }
}

function preparePointDraft(lat, lng, name = "") {
  els.editingPointId.value = "";
  els.draftLat.value = String(lat);
  els.draftLng.value = String(lng);
  els.draftCoordLabel.value = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  els.pointName.value = name;
  if (!els.pointVolume.value) els.pointVolume.value = "1";
  if (!els.pointServiceMin.value) els.pointServiceMin.value = "5";

  if (tempMarker) map.removeLayer(tempMarker);
  tempMarker = L.marker([lat, lng], { opacity: 0.65 }).addTo(map).bindPopup("신규 수거지 후보").openPopup();
  showToast("수거지 정보를 입력하고 저장하세요.");
}

function savePointFromForm() {
  const lat = Number(els.draftLat.value);
  const lng = Number(els.draftLng.value);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return showToast("지도 클릭 또는 검색 결과로 좌표를 먼저 선택하세요.");
  }

  const point = {
    id: els.editingPointId.value || uid(),
    name: els.pointName.value.trim() || `수거지 ${state.points.length + 1}`,
    lat,
    lng,
    volume: Number(els.pointVolume.value),
    serviceMin: Number(els.pointServiceMin.value),
    twStart: els.pointTwStart.value || "00:00",
    twEnd: els.pointTwEnd.value || "23:59",
  };

  if (!validateTimeWindow(point.twStart, point.twEnd)) {
    return showToast("가능 종료 시간은 시작 시간보다 늦어야 합니다.");
  }
  if (point.volume < 0 || point.serviceMin < 0) {
    return showToast("수거량과 작업시간은 0 이상이어야 합니다.");
  }

  const idx = state.points.findIndex((p) => p.id === point.id);
  if (idx >= 0) state.points[idx] = point;
  else state.points.push(point);

  state.lastResult = null;
  clearPointForm();
  saveAndRender();
  showToast(idx >= 0 ? "수거지를 수정했습니다." : "수거지를 추가했습니다.");
}

function clearPointForm() {
  els.editingPointId.value = "";
  els.draftLat.value = "";
  els.draftLng.value = "";
  els.draftCoordLabel.value = "";
  els.pointName.value = "";
  els.pointVolume.value = "1";
  els.pointServiceMin.value = "5";
  els.pointTwStart.value = "08:00";
  els.pointTwEnd.value = "18:00";
  if (tempMarker) {
    map.removeLayer(tempMarker);
    tempMarker = null;
  }
}

function editPoint(id) {
  const p = state.points.find((x) => x.id === id);
  if (!p) return;
  els.editingPointId.value = p.id;
  els.draftLat.value = String(p.lat);
  els.draftLng.value = String(p.lng);
  els.draftCoordLabel.value = `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
  els.pointName.value = p.name;
  els.pointVolume.value = String(p.volume);
  els.pointServiceMin.value = String(p.serviceMin);
  els.pointTwStart.value = p.twStart;
  els.pointTwEnd.value = p.twEnd;
  map.setView([p.lat, p.lng], 16);
  showToast("수거지 정보를 수정할 수 있습니다.");
}

function deletePoint(id) {
  state.points = state.points.filter((p) => p.id !== id);
  state.lastResult = null;
  saveAndRender();
  showToast("수거지를 삭제했습니다.");
}

function addVehicleFromForm() {
  const vehicle = {
    id: uid(),
    name: els.vehicleName.value.trim() || `차량 ${state.vehicles.length + 1}`,
    capacity: Number(els.vehicleCapacity.value),
    speedKmh: Number(els.vehicleSpeed.value),
    start: els.vehicleStart.value || "08:00",
    end: els.vehicleEnd.value || "18:00",
  };
  if (!validateTimeWindow(vehicle.start, vehicle.end)) {
    return showToast("운행 종료 시간은 시작 시간보다 늦어야 합니다.");
  }
  if (vehicle.capacity <= 0 || vehicle.speedKmh <= 0) {
    return showToast("적재용량과 평균속도는 0보다 커야 합니다.");
  }
  state.vehicles.push(vehicle);
  state.lastResult = null;
  els.vehicleName.value = `차량 ${state.vehicles.length + 1}`;
  saveAndRender();
  showToast("차량을 추가했습니다.");
}

function deleteVehicle(id) {
  state.vehicles = state.vehicles.filter((v) => v.id !== id);
  state.lastResult = null;
  saveAndRender();
  showToast("차량을 삭제했습니다.");
}

function runOptimization() {
  if (state.points.length === 0) return showToast("수거지를 먼저 등록하세요.");
  if (state.vehicles.length === 0) return showToast("운용 차량을 먼저 추가하세요.");

  const detourFactor = Number(els.detourFactor.value) || 1.3;
  const result = optimizeRoutes({
    depot: state.depot,
    points: state.points,
    vehicles: state.vehicles,
    detourFactor,
  });

  state.lastResult = result;
  saveState();
  renderResults();
  renderRoutesOnMap(result);
  const assigned = result.routes.reduce((sum, r) => sum + r.stops.length, 0);
  showToast(`최적화 완료: ${assigned}/${state.points.length}개 수거지 배정`);
}

function optimizeRoutes({ depot, points, vehicles, detourFactor }) {
  const routes = vehicles.map((vehicle) => ({
    vehicle,
    stops: [],
    schedule: scheduleRoute(vehicle, [], depot, detourFactor),
  }));

  const unassigned = [...points];

  // Regret-2 Cheapest Insertion
  while (unassigned.length > 0) {
    let choice = null;

    for (const point of unassigned) {
      const insertions = [];

      for (let r = 0; r < routes.length; r += 1) {
        const route = routes[r];
        if (route.stops.reduce((sum, p) => sum + p.volume, 0) + point.volume > route.vehicle.capacity) continue;

        for (let pos = 0; pos <= route.stops.length; pos += 1) {
          const candidateStops = insertAt(route.stops, pos, point);
          const newSchedule = scheduleRoute(route.vehicle, candidateStops, depot, detourFactor);
          if (!newSchedule.feasible) continue;

          const currentSchedule = route.schedule || scheduleRoute(route.vehicle, route.stops, depot, detourFactor);
          const addedDistance = newSchedule.distanceKm - currentSchedule.distanceKm;
          const addedMinutes = newSchedule.totalMinutes - currentSchedule.totalMinutes;
          const addedWaiting = newSchedule.waitingMin - currentSchedule.waitingMin;

          // 거리 중심이되, 시간과 대기가 너무 늘어나는 삽입을 약하게 벌점 처리합니다.
          const cost = addedDistance + (addedMinutes / 60) * 0.15 + Math.max(0, addedWaiting) * 0.01;

          insertions.push({
            routeIndex: r,
            pos,
            point,
            schedule: newSchedule,
            cost,
          });
        }
      }

      if (!insertions.length) continue;
      insertions.sort((a, b) => a.cost - b.cost);
      const best = insertions[0];
      const second = insertions[1];
      const regret = second ? second.cost - best.cost : 9999;

      if (!choice || regret > choice.regret || (Math.abs(regret - choice.regret) < 1e-9 && best.cost < choice.best.cost)) {
        choice = { point, best, regret };
      }
    }

    if (!choice) break;

    const route = routes[choice.best.routeIndex];
    route.stops.splice(choice.best.pos, 0, choice.point);
    route.schedule = choice.best.schedule;

    const idx = unassigned.findIndex((p) => p.id === choice.point.id);
    if (idx >= 0) unassigned.splice(idx, 1);
  }

  // 각 차량 경로에 2-opt local improvement 적용
  for (const route of routes) {
    improveRouteWithTwoOpt(route, depot, detourFactor);
    route.schedule = scheduleRoute(route.vehicle, route.stops, depot, detourFactor);
  }

  const totalDistanceKm = routes.reduce((sum, r) => sum + (r.schedule?.distanceKm || 0), 0);
  const totalTravelMin = routes.reduce((sum, r) => sum + (r.schedule?.travelMin || 0), 0);
  const totalWaitingMin = routes.reduce((sum, r) => sum + (r.schedule?.waitingMin || 0), 0);

  return {
    algorithm: "Regret-2 Cheapest Insertion + 2-opt",
    detourFactor,
    createdAt: new Date().toISOString(),
    routes,
    unassigned,
    summary: {
      totalDistanceKm,
      totalTravelMin,
      totalWaitingMin,
      assignedCount: routes.reduce((sum, r) => sum + r.stops.length, 0),
      unassignedCount: unassigned.length,
    },
  };
}

function improveRouteWithTwoOpt(route, depot, detourFactor) {
  if (route.stops.length < 4) return;
  let improved = true;
  let guard = 0;

  while (improved && guard < 80) {
    improved = false;
    guard += 1;
    const current = scheduleRoute(route.vehicle, route.stops, depot, detourFactor);
    if (!current.feasible) return;

    for (let i = 0; i < route.stops.length - 2; i += 1) {
      for (let j = i + 2; j < route.stops.length; j += 1) {
        const candidateStops = [
          ...route.stops.slice(0, i + 1),
          ...route.stops.slice(i + 1, j + 1).reverse(),
          ...route.stops.slice(j + 1),
        ];
        const candidate = scheduleRoute(route.vehicle, candidateStops, depot, detourFactor);
        if (candidate.feasible && candidate.distanceKm + 0.001 < current.distanceKm) {
          route.stops = candidateStops;
          route.schedule = candidate;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
  }
}

function scheduleRoute(vehicle, stops, depot, detourFactor) {
  const startTime = parseTime(vehicle.start);
  const vehicleEnd = parseTime(vehicle.end);
  let time = startTime;
  let loc = depot;
  let distanceKm = 0;
  let travelMin = 0;
  let waitingMin = 0;
  let load = 0;
  const events = [];

  for (const p of stops) load += Number(p.volume || 0);
  if (load > vehicle.capacity) {
    return { feasible: false, reason: "capacity", load, distanceKm: Infinity, totalMinutes: Infinity, waitingMin: Infinity, travelMin: Infinity };
  }

  for (const stop of stops) {
    const legKm = roadDistanceKm(loc, stop, detourFactor);
    const legMin = (legKm / vehicle.speedKmh) * 60;
    distanceKm += legKm;
    travelMin += legMin;
    time += legMin;

    const rawArrival = time;
    const twStart = parseTime(stop.twStart || "00:00");
    const twEnd = parseTime(stop.twEnd || "23:59");
    let wait = 0;

    if (time < twStart) {
      wait = twStart - time;
      waitingMin += wait;
      time = twStart;
    }
    if (time > twEnd) {
      return { feasible: false, reason: "time_window", load, distanceKm: Infinity, totalMinutes: Infinity, waitingMin: Infinity, travelMin: Infinity };
    }

    const serviceStart = time;
    time += Number(stop.serviceMin || 0);
    const depart = time;

    events.push({
      stop,
      legKm,
      legMin,
      arrival: rawArrival,
      serviceStart,
      depart,
      wait,
    });
    loc = stop;
  }

  const returnKm = stops.length ? roadDistanceKm(loc, depot, detourFactor) : 0;
  const returnMin = (returnKm / vehicle.speedKmh) * 60;
  distanceKm += returnKm;
  travelMin += returnMin;
  time += returnMin;

  if (time > vehicleEnd) {
    return { feasible: false, reason: "vehicle_end", load, distanceKm: Infinity, totalMinutes: Infinity, waitingMin: Infinity, travelMin: Infinity };
  }

  return {
    feasible: true,
    events,
    startTime,
    endTime: time,
    totalMinutes: time - startTime,
    load,
    distanceKm,
    travelMin,
    waitingMin,
    returnKm,
    returnMin,
  };
}

function renderAll() {
  renderDepot();
  renderPoints();
  renderVehicles();
  renderResults();
  if (state.lastResult) renderRoutesOnMap(state.lastResult);
}

function renderDepot() {
  els.depotInfo.textContent = `${state.depot.name}: ${state.depot.lat.toFixed(6)}, ${state.depot.lng.toFixed(6)}`;
  if (depotMarker) map.removeLayer(depotMarker);
  depotMarker = L.marker([state.depot.lat, state.depot.lng], {
    title: "차고지",
  }).addTo(map).bindPopup(`<strong>차고지/선별장</strong><br>${escapeHtml(state.depot.name)}`);
}

function renderPoints() {
  els.pointCountBadge.textContent = `${state.points.length}개`;

  for (const marker of pointMarkers.values()) map.removeLayer(marker);
  pointMarkers.clear();

  state.points.forEach((p, idx) => {
    const marker = L.marker([p.lat, p.lng], { title: p.name })
      .addTo(map)
      .bindPopup(`<strong>${idx + 1}. ${escapeHtml(p.name)}</strong><br>수거량 ${p.volume}, ${p.twStart}~${p.twEnd}`);
    marker.on("click", () => editPoint(p.id));
    pointMarkers.set(p.id, marker);
  });

  if (!state.points.length) {
    els.pointsList.innerHTML = `<div class="muted">등록된 수거지가 없습니다.</div>`;
    return;
  }

  els.pointsList.innerHTML = state.points.map((p, idx) => `
    <div class="list-item">
      <div>
        <h3>${idx + 1}. ${escapeHtml(p.name)}</h3>
        <p>수거량 ${p.volume} / 작업 ${p.serviceMin}분 / 가능 ${p.twStart}~${p.twEnd}</p>
        <p>${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</p>
      </div>
      <div class="item-actions">
        <button class="secondary" data-action="edit-point" data-id="${p.id}">수정</button>
        <button class="danger" data-action="delete-point" data-id="${p.id}">삭제</button>
      </div>
    </div>
  `).join("");

  els.pointsList.querySelectorAll("button").forEach((btn) => {
    const id = btn.dataset.id;
    if (btn.dataset.action === "edit-point") btn.addEventListener("click", () => editPoint(id));
    if (btn.dataset.action === "delete-point") btn.addEventListener("click", () => deletePoint(id));
  });
}

function renderVehicles() {
  els.vehicleCountBadge.textContent = `${state.vehicles.length}대`;
  if (!state.vehicles.length) {
    els.vehiclesList.innerHTML = `<div class="muted">등록된 차량이 없습니다.</div>`;
    els.vehicleName.value = "차량 1";
    return;
  }

  els.vehiclesList.innerHTML = state.vehicles.map((v, idx) => `
    <div class="list-item">
      <div>
        <h3>${idx + 1}. ${escapeHtml(v.name)}</h3>
        <p>용량 ${v.capacity} / 속도 ${v.speedKmh}km/h / 운행 ${v.start}~${v.end}</p>
      </div>
      <div class="item-actions">
        <button class="danger" data-action="delete-vehicle" data-id="${v.id}">삭제</button>
      </div>
    </div>
  `).join("");

  els.vehiclesList.querySelectorAll("button").forEach((btn) => {
    if (btn.dataset.action === "delete-vehicle") btn.addEventListener("click", () => deleteVehicle(btn.dataset.id));
  });
}

function renderResults() {
  const result = state.lastResult;
  els.downloadCsvBtn.disabled = !result;
  if (!result) {
    els.results.classList.add("muted");
    els.results.innerHTML = "아직 최적화 결과가 없습니다.";
    clearRouteLayers();
    return;
  }

  els.results.classList.remove("muted");
  const summary = result.summary;
  const routeHtml = result.routes.map((route, routeIdx) => {
    const s = route.schedule;
    const color = ROUTE_COLORS[routeIdx % ROUTE_COLORS.length];
    const rows = s.events.length
      ? s.events.map((ev, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td>${formatTime(ev.serviceStart)}</td>
            <td>${escapeHtml(ev.stop.name)}</td>
            <td>${ev.stop.volume}</td>
            <td>${ev.wait ? `${round1(ev.wait)}분` : "-"}</td>
            <td>${formatTime(ev.depart)}</td>
          </tr>
        `).join("")
      : `<tr><td colspan="6" class="muted">배정된 수거지가 없습니다.</td></tr>`;

    return `
      <div class="route-card" style="border-top: 4px solid ${color}">
        <header>
          <h3>${escapeHtml(route.vehicle.name)}</h3>
          <p>수거지 ${route.stops.length}개 / 적재 ${round1(s.load)}/${route.vehicle.capacity} / 거리 ${round1(s.distanceKm)}km / 종료 ${formatTime(s.endTime)}</p>
        </header>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>#</th><th>도착/시작</th><th>수거지</th><th>수거량</th><th>대기</th><th>출발</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");

  const unassignedHtml = result.unassigned.length
    ? `<div class="unassigned"><strong>미배정 ${result.unassigned.length}개</strong><br>${result.unassigned.map((p) => escapeHtml(p.name)).join(", ")}<br><span>차량 용량, 가능시간대, 운행 종료 시간을 완화하거나 차량을 추가하세요.</span></div>`
    : "";

  els.results.innerHTML = `
    <div class="summary-box">
      <div class="metric"><strong>${summary.assignedCount}/${state.points.length}</strong><span>배정 수거지</span></div>
      <div class="metric"><strong>${round1(summary.totalDistanceKm)}km</strong><span>예상 총 거리</span></div>
      <div class="metric"><strong>${round1(summary.totalTravelMin)}분</strong><span>예상 주행시간</span></div>
      <div class="metric"><strong>${round1(summary.totalWaitingMin)}분</strong><span>시간창 대기</span></div>
    </div>
    <p class="hint">알고리즘: ${result.algorithm}. 도로거리 근사: 직선거리 × ${result.detourFactor}.</p>
    ${routeHtml}
    ${unassignedHtml}
  `;
}

function renderRoutesOnMap(result) {
  clearRouteLayers();
  result.routes.forEach((route, idx) => {
    if (!route.stops.length) return;
    const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
    const latlngs = [state.depot, ...route.stops, state.depot].map((p) => [p.lat, p.lng]);
    const polyline = L.polyline(latlngs, { color, weight: 4, opacity: 0.82 }).addTo(map);
    routeLayers.push(polyline);

    route.stops.forEach((p, stopIdx) => {
      const marker = L.marker([p.lat, p.lng], {
        icon: L.divIcon({
          className: "route-label",
          html: `${idx + 1}-${stopIdx + 1}`,
          iconSize: [34, 20],
        }),
      }).addTo(map);
      routeLayers.push(marker);
    });
  });

  const all = [state.depot, ...state.points].map((p) => [p.lat, p.lng]);
  if (all.length > 1) map.fitBounds(L.latLngBounds(all), { padding: [30, 30] });
}

function clearRouteLayers() {
  routeLayers.forEach((layer) => map.removeLayer(layer));
  routeLayers = [];
}

function scheduleMapResize() {
  if (mapResizeFrame) cancelAnimationFrame(mapResizeFrame);
  mapResizeFrame = requestAnimationFrame(() => {
    map.invalidateSize();
    mapResizeFrame = null;
  });
}

function saveAndRender() {
  saveState();
  renderAll();
}

function loadDemoData() {
  state.depot = { id: "depot", name: "창원시청 인근 차고지", lat: 35.2279, lng: 128.6810 };
  state.points = [
    p("중앙동 A아파트", 35.2246, 128.6817, 2.0, 6, "08:00", "12:00"),
    p("상남동 상가 재활용장", 35.2212, 128.6865, 1.5, 5, "09:00", "15:00"),
    p("용호동 공동주택", 35.2353, 128.6828, 2.3, 6, "08:00", "13:00"),
    p("반림동 B아파트", 35.2397, 128.6708, 1.7, 5, "10:00", "18:00"),
    p("사파동 C단지", 35.2159, 128.7021, 2.7, 7, "08:00", "16:00"),
    p("대방동 재활용 거점", 35.2104, 128.7102, 1.6, 5, "09:30", "17:00"),
    p("가음정동 D아파트", 35.2055, 128.6905, 2.2, 6, "08:00", "14:00"),
    p("성주동 E단지", 35.1975, 128.7010, 2.4, 6, "10:00", "18:00"),
    p("봉곡동 공동주택", 35.2490, 128.6630, 1.9, 5, "08:00", "15:30"),
    p("명서동 F아파트", 35.2451, 128.6468, 2.1, 6, "09:00", "17:30"),
  ];
  state.vehicles = [
    { id: uid(), name: "1호차", capacity: 10, speedKmh: 24, start: "08:00", end: "18:00" },
    { id: uid(), name: "2호차", capacity: 9, speedKmh: 24, start: "08:00", end: "18:00" },
  ];
  state.lastResult = null;
  els.vehicleName.value = "차량 3";
  saveAndRender();
  showToast("샘플 데이터를 불러왔습니다. 최적화를 실행해보세요.");
}

function p(name, lat, lng, volume, serviceMin, twStart, twEnd) {
  return { id: uid(), name, lat, lng, volume, serviceMin, twStart, twEnd };
}

function resetAll() {
  if (!confirm("전체 데이터를 초기화할까요?")) return;
  state.depot = { ...CHANGWON_CITY_HALL };
  state.points = [];
  state.vehicles = [];
  state.lastResult = null;
  localStorage.removeItem(STORAGE_KEY);
  clearPointForm();
  renderAll();
  showToast("초기화했습니다.");
}

function downloadCsv() {
  if (!state.lastResult) return;
  const rows = [["vehicle", "order", "point", "arrival_start", "depart", "volume", "lat", "lng"]];
  for (const route of state.lastResult.routes) {
    for (let i = 0; i < route.schedule.events.length; i += 1) {
      const ev = route.schedule.events[i];
      rows.push([
        route.vehicle.name,
        String(i + 1),
        ev.stop.name,
        formatTime(ev.serviceStart),
        formatTime(ev.depart),
        String(ev.stop.volume),
        String(ev.stop.lat),
        String(ev.stop.lng),
      ]);
    }
  }
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `recycle-routes-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function csvCell(value) {
  const s = String(value ?? "");
  return `"${s.replaceAll('"', '""')}"`;
}

function insertAt(arr, pos, item) {
  return [...arr.slice(0, pos), item, ...arr.slice(pos)];
}

function roadDistanceKm(a, b, detourFactor = 1.3) {
  return haversineKm(a.lat, a.lng, b.lat, b.lng) * detourFactor;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (deg) => deg * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const s1 = Math.sin(dLat / 2) ** 2;
  const s2 = Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s1 + s2));
}

function parseTime(hhmm) {
  const [h, m] = String(hhmm || "00:00").split(":").map(Number);
  return h * 60 + m;
}

function formatTime(totalMin) {
  const min = Math.round(totalMin);
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function validateTimeWindow(start, end) {
  return parseTime(end) > parseTime(start);
}

function round1(n) {
  return Math.round(Number(n || 0) * 10) / 10;
}

function shortName(displayName) {
  return String(displayName || "").split(",")[0].trim() || "검색 수거지";
}

function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  setTimeout(() => els.toast.classList.remove("show"), 2200);
}

function saveState() {
  const serializable = {
    depot: state.depot,
    points: state.points,
    vehicles: state.vehicles,
    lastResult: state.lastResult,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.depot) return null;
    return parsed;
  } catch {
    return null;
  }
}

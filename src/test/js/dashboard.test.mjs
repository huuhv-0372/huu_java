// static/js/admin/dashboard.js: KPI "Đơn đang xử lý" (activeOrders) và "Doanh thu" (totalRevenue, completedOrders, dòng
// quy đổi USD) cập nhật từ JSON biểu đồ, lúc tải trang và mỗi sự kiện đơn hàng realtime; payload sai → giữ số cũ, hiện
// thông báo lỗi. Chart.js được thay bằng lớp giả.
import {afterEach, beforeEach, mock, test} from "node:test";
import assert from "node:assert";
import {FakeDocument, FakeElement, flush, jsonResponse, load} from "./support/sandbox.mjs";

beforeEach(() => mock.timers.enable({apis: ["setTimeout"]}));
afterEach(() => mock.timers.reset());

function payload(activeOrders) {
    return {
        monthLabels: ["Th11/2026"], monthRevenues: [150000],
        statusLabels: ["Chờ xác nhận", "Đang xử lý"], statusCounts: [2, 3],
        topProductLabels: [], topProductQuantities: [],
        activeOrders
    };
}

function revenuePayload(totalRevenue, completedOrders) {
    return {...payload(4), totalRevenue, completedOrders};
}

// usdDataset: thuộc tính của dòng "≈ … USD" như trang SSR render (null = trang không có tỷ giá → không có dòng đó)
function setup(responses, {usdDataset = {revenueUsd: "", rate: "25400", currency: "USD"}} = {}) {
    const kpi = new FakeElement({dataset: {dashboardActiveOrders: ""}, text: "3"});
    const revenue = new FakeElement({dataset: {dashboardRevenue: ""}, text: "1.000.000 đ"});
    const usd = usdDataset ? new FakeElement({dataset: usdDataset, text: "≈ 39.37 USD"}) : null;
    const completed = new FakeElement({dataset: {dashboardCompletedOrders: ""}, text: "2"});
    const errorBox = new FakeElement({id: "dashboardChartsError"});
    errorBox.hidden = true;
    const document = new FakeDocument([
        new FakeElement({id: "dashboardCharts", dataset: {chartsUrl: "/admin/dashboard/charts"}}),
        new FakeElement({id: "revenueChart"}),
        new FakeElement({id: "statusChart"}),
        new FakeElement({id: "topProductsChart"}),
        kpi, revenue, completed, errorBox, ...(usd ? [usd] : [])]);
    const charts = [];

    class Chart {
        constructor(canvas, config) {
            this.canvas = canvas;
            this.data = config.data;
            this.updates = 0;
            charts.push(this);
        }

        update() {
            this.updates++;
        }
    }

    const fetch = mock.fn(() => Promise.resolve(jsonResponse(responses.shift())));
    load(["admin/dashboard.js"], {document, Chart, fetch, console: {warn: () => {}}});
    return {kpi, revenue, usd, completed, errorBox, document, fetch, charts};
}

async function resync(document) {
    document.dispatchEvent({type: "admin:realtime-resync", detail: {initial: false}});
    mock.timers.tick(1000);
    await flush();
}

test("page load: KPI shows activeOrders from the chart JSON", async () => {
    const {kpi, fetch, charts} = setup([payload(4)]);
    await flush();

    assert.strictEqual(fetch.mock.callCount(), 1);
    assert.strictEqual(fetch.mock.calls[0].arguments[0], "/admin/dashboard/charts");
    assert.strictEqual(kpi.textContent, "4");
    assert.strictEqual(charts.length, 2, "revenue + status charts; no top products yet");
});

test("order event: reloads after the debounce and updates the KPI with the server count", async () => {
    const {kpi, document, fetch} = setup([payload(4), payload(5)]);
    await flush();

    document.dispatchEvent({type: "admin:orders-changed", detail: {type: "ORDER_PLACED", pendingCount: 3}});
    mock.timers.tick(999);
    await flush();
    assert.strictEqual(fetch.mock.callCount(), 1);
    mock.timers.tick(1);
    await flush();

    assert.strictEqual(fetch.mock.callCount(), 2);
    assert.strictEqual(kpi.textContent, "5");
});

// Instance cũ (rolling deploy) chưa có activeOrders, hoặc giá trị lạ: biểu đồ vẫn vẽ, KPI giữ số đang hiện
for (const [name, value] of [["missing", undefined], ["a string", "7"], ["negative", -1], ["fractional", 1.5]]) {
    test(`activeOrders ${name}: charts are still updated, the KPI keeps its value, no error box`, async () => {
        const {kpi, errorBox, document, charts} = setup([payload(4), payload(value)]);
        await flush();

        document.dispatchEvent({type: "admin:realtime-resync", detail: {initial: false}});
        mock.timers.tick(1000);
        await flush();

        assert.strictEqual(kpi.textContent, "4");
        assert.strictEqual(errorBox.hidden, true);
        assert.deepStrictEqual(charts.map(chart => chart.updates), [1, 1]);
    });
}

test("first payload without activeOrders: charts are drawn and the server-rendered KPI stays", async () => {
    const {kpi, errorBox, charts} = setup([payload(undefined)]);
    await flush();

    assert.strictEqual(kpi.textContent, "3");
    assert.strictEqual(errorBox.hidden, true);
    assert.strictEqual(charts.length, 2);
});

test("payload without chart arrays: keeps the previous charts and shows the error box", async () => {
    const {kpi, errorBox, document, charts} = setup([payload(4), {activeOrders: 9}]);
    await flush();

    document.dispatchEvent({type: "admin:realtime-resync", detail: {initial: false}});
    mock.timers.tick(1000);
    await flush();

    assert.strictEqual(kpi.textContent, "4");
    assert.strictEqual(errorBox.hidden, false);
    assert.deepStrictEqual(charts.map(chart => chart.updates), [0, 0]);
});

test("page load: revenue, USD line and completed orders show the values of the chart JSON", async () => {
    // 31.354.125,5 đ: số lẻ + 0,5 → làm tròn HALF_EVEN lên (như #numbers.formatDecimal); / 25.400 = 1.234,414… USD
    const {revenue, usd, completed} = setup([revenuePayload(31354125.5, 12)]);
    await flush();

    assert.strictEqual(revenue.textContent, "31.354.126 đ");
    assert.strictEqual(usd.textContent, "≈ 1,234.41 USD");
    assert.strictEqual(completed.textContent, "12");
});

test("half đồng on an even amount rounds down, like the server-rendered page", async () => {
    const {revenue} = setup([revenuePayload(1250000.5, 1)]);
    await flush();

    assert.strictEqual(revenue.textContent, "1.250.000 đ");
});

test("order status event: revenue card is reloaded with the server totals", async () => {
    const {revenue, usd, completed, document, fetch} = setup([revenuePayload(1000000, 2), revenuePayload(1508000, 3)]);
    await flush();

    // admin chuyển một đơn 508.000 đ sang "Hoàn thành" → realtime.js phát admin:orders-changed
    document.dispatchEvent({type: "admin:orders-changed", detail: {type: "ORDER_STATUS_CHANGED", pendingCount: 0}});
    mock.timers.tick(1000);
    await flush();

    assert.strictEqual(fetch.mock.callCount(), 2);
    assert.strictEqual(revenue.textContent, "1.508.000 đ");
    assert.strictEqual(usd.textContent, "≈ 59.37 USD");
    assert.strictEqual(completed.textContent, "3");
});

test("page without an exchange rate: revenue and completed orders still update", async () => {
    const {revenue, completed, errorBox} = setup([revenuePayload(2000000, 5)], {usdDataset: null});
    await flush();

    assert.strictEqual(revenue.textContent, "2.000.000 đ");
    assert.strictEqual(completed.textContent, "5");
    assert.strictEqual(errorBox.hidden, true);
});

for (const [name, dataset] of [["missing rate", {revenueUsd: "", currency: "USD"}],
    ["zero rate", {revenueUsd: "", rate: "0", currency: "USD"}],
    ["bad currency", {revenueUsd: "", rate: "25400", currency: "<b>"}]]) {
    test(`USD line with ${name}: keeps its server-rendered text, revenue is updated`, async () => {
        const {revenue, usd} = setup([revenuePayload(2000000, 5)], {usdDataset: dataset});
        await flush();

        assert.strictEqual(revenue.textContent, "2.000.000 đ");
        assert.strictEqual(usd.textContent, "≈ 39.37 USD");
    });
}

// Instance cũ (rolling deploy) chưa có hai field này, hoặc giá trị lạ: biểu đồ vẫn vẽ, thẻ giữ số đang hiện
for (const [name, totalRevenue, completedOrders] of [["missing", undefined, undefined], ["strings", "1000", "4"],
    ["negative", -1, -1], ["not finite / fractional", null, 2.5]]) {
    test(`totalRevenue/completedOrders ${name}: the revenue card keeps its values, no error box`, async () => {
        const {revenue, usd, completed, errorBox, document, charts} =
            setup([revenuePayload(1000000, 2), revenuePayload(totalRevenue, completedOrders)]);
        await flush();

        await resync(document);

        assert.strictEqual(revenue.textContent, "1.000.000 đ");
        assert.strictEqual(usd.textContent, "≈ 39.37 USD");
        assert.strictEqual(completed.textContent, "2");
        assert.strictEqual(errorBox.hidden, true);
        assert.deepStrictEqual(charts.map(chart => chart.updates), [1, 1]);
    });
}

(() => {
  "use strict";

  const cfg = window.VENDORA_CONFIG || {};
  const $ = id => document.getElementById(id);

  const loginPanel = $("loginPanel");
  const dashboard = $("dashboard");

  let supabase = null;
  let products = [];
  let sourcingByProduct = new Map();
  let orders = [];

  function notice(id, message, error = false) {
    const el = $(id);
    el.textContent = message;
    el.classList.toggle("error", error);
    el.style.display = "block";
  }

  function clearNotice(id) {
    const el = $(id);
    el.textContent = "";
    el.style.display = "none";
    el.classList.remove("error");
  }

  function money(value) {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2
    }).format(Number(value || 0));
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[c]));
  }

  function toDateTimeLocal(value) {
    if (!value) return "";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";

    return new Date(
      date.getTime() - date.getTimezoneOffset() * 60000
    ).toISOString().slice(0, 16);
  }

  function fromDateTimeLocal(value) {
    if (!value) return null;

    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  function updateProfit() {
    const sell = Number($("sellingPrice").value);
    const cost = Number($("supplierCost").value);

    $("profitPreview").value =
      $("sellingPrice").value !== "" &&
      $("supplierCost").value !== ""
        ? money(sell - cost)
        : "Enter both prices";
  }

  function resetForm() {
    $("productForm").reset();
    $("productId").value = "";
    $("isActive").checked = true;
    $("formTitle").textContent = "Add a product";
    $("saveButton").textContent = "Save product";
    $("profitPreview").value = "Enter both prices";
    clearNotice("formNotice");
  }

  // PRODUCT MANAGEMENT

  async function loadProducts() {
    $("productCards").innerHTML = '<p class="small">Loading products...</p>';

    const [pResult, sResult] = await Promise.all([
      supabase.from("products")
        .select("id,sku,name,category,description,image_url,gallery_images,selling_price,compare_at_price,variants,is_active")
        .order("created_at", { ascending: false }),

      supabase.from("product_sourcing")
        .select("product_id,supplier_name,supplier_url,supplier_cost,internal_notes")
    ]);

    if (pResult.error) throw pResult.error;
    if (sResult.error) throw sResult.error;

    products = pResult.data || [];

    sourcingByProduct = new Map(
      (sResult.data || []).map(x => [x.product_id, x])
    );

    renderProducts();
  }

  function renderProducts() {
    const host = $("productCards");
    const query = ($("productSearch")?.value || "").trim().toLowerCase();
    const filtered = products.filter(p => [p.name,p.sku,p.category].join(" ").toLowerCase().includes(query));
    if (!filtered.length) {
      host.innerHTML = `<p class="small">${products.length ? "No products match your search." : "No products yet. Add your first product above."}</p>`;
      return;
    }
    host.innerHTML = filtered.map(p => {
      const s = sourcingByProduct.get(p.id) || {};
      const sell = Number(p.selling_price || 0);
      const cost = Number(s.supplier_cost || 0);
      const image = p.image_url
        ? `<img class="admin-thumb" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" loading="lazy" onerror="this.remove()">`
        : `<div class="admin-thumb admin-thumb-fallback">▧</div>`;
      return `<article class="admin-product-card">
        ${image}
        <div>
          <div class="admin-card-head"><strong>${escapeHtml(p.name)}</strong><span class="status ${p.is_active ? "on" : ""}">${p.is_active ? "Active" : "Hidden"}</span></div>
          <div class="admin-product-meta"><span>${escapeHtml(p.sku)}</span><span>·</span><span>${escapeHtml(p.category || "Uncategorised")}</span></div>
          <div class="admin-product-meta"><strong>${money(sell)}</strong><span>Supplier cost: ${s.supplier_cost == null ? "—" : money(cost)}</span><span>Profit: ${s.supplier_cost == null ? "—" : money(sell-cost)}</span></div>
          <div class="admin-product-actions">
            <button class="secondary" data-edit="${escapeHtml(p.id)}" type="button">Edit</button>
            <button class="secondary" data-toggle="${escapeHtml(p.id)}" type="button">${p.is_active ? "Hide" : "Publish"}</button>
            <button class="danger" data-delete-product="${escapeHtml(p.id)}" type="button">Delete</button>
          </div>
        </div>
      </article>`;
    }).join("");
    host.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => editProduct(b.dataset.edit)));
    host.querySelectorAll("[data-toggle]").forEach(b => b.addEventListener("click", () => toggleProduct(b.dataset.toggle)));
    host.querySelectorAll("[data-delete-product]").forEach(b => b.addEventListener("click", () => deleteProduct(b.dataset.deleteProduct)));
  }

  async function deleteProduct(id) {
    const p = products.find(x => x.id === id);
    if (!p) return;
    const typed = window.prompt(`Permanently delete "${p.name}"? This removes it from the catalogue. Existing order snapshots are intended to remain.

Type the exact SKU to confirm: ${p.sku}`);
    if (typed !== p.sku) {
      if (typed !== null) notice("listNotice", "Product deletion cancelled because the SKU did not match.", true);
      return;
    }
    try {
      const { data: deleted, error } = await supabase.from("products").delete().eq("id", id).select("id").maybeSingle();
      if (error) throw error;
      if (!deleted) throw new Error("No product was deleted. Your Supabase admin DELETE policy may be missing or the product may already be removed.");
      // Clean up any sourcing row left behind if the database does not cascade it.
      const cleanup = await supabase.from("product_sourcing").delete().eq("product_id", id);
      if (cleanup.error) console.warn("Product deleted; sourcing cleanup may need review:", cleanup.error.message);
      notice("listNotice", `Product ${p.sku} deleted.`);
      await loadProducts();
    } catch (err) {
      notice("listNotice", `Could not delete product. ${err.message || "Check admin permissions and database relationships."}`, true);
    }
  }

  function editProduct(id) {
    const p = products.find(x => x.id === id);
    if (!p) return;

    const s = sourcingByProduct.get(id) || {};

    $("productId").value = p.id;
    $("sku").value = p.sku || "";
    $("name").value = p.name || "";
    $("category").value = p.category || "Other";
    $("imageUrl").value = p.image_url || "";
    $("galleryImages").value = Array.isArray(p.gallery_images) ? p.gallery_images.join("\n") : "";
    $("description").value = p.description || "";
    $("sellingPrice").value = p.selling_price ?? "";
    $("comparePrice").value = p.compare_at_price ?? "";
    $("supplierName").value = s.supplier_name || "";
    $("supplierCost").value = s.supplier_cost ?? "";
    $("supplierUrl").value = s.supplier_url || "";
    $("internalNotes").value = s.internal_notes || "";

    $("variants").value = p.variants
      ? JSON.stringify(p.variants, null, 2)
      : "";

    $("isActive").checked = !!p.is_active;
    $("formTitle").textContent = "Edit product";
    $("saveButton").textContent = "Update product";

    updateProfit();
    clearNotice("formNotice");

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function saveProduct(event) {
    event.preventDefault();
    clearNotice("formNotice");

    const button = $("saveButton");
    button.disabled = true;

    try {
      let variants = null;

      if ($("variants").value.trim()) {
        variants = JSON.parse($("variants").value);
      }

      const payload = {
        sku: $("sku").value.trim(),
        name: $("name").value.trim(),
        category: $("category").value,
        description: $("description").value.trim() || null,
        image_url: $("imageUrl").value.trim() || null,
        gallery_images: $("galleryImages").value.split(/\r?\n/).map(url => url.trim()).filter(Boolean).slice(0, 10),
        selling_price: Number($("sellingPrice").value),
        compare_at_price: $("comparePrice").value === ""
          ? null
          : Number($("comparePrice").value),
        variants,
        is_active: $("isActive").checked
      };

      let saved;

      if ($("productId").value) {
        const result = await supabase
          .from("products")
          .update(payload)
          .eq("id", $("productId").value)
          .select("id")
          .single();

        if (result.error) throw result.error;
        saved = { id: result.data.id };

      } else {
        const result = await supabase
          .from("products")
          .insert(payload)
          .select("id")
          .single();

        if (result.error) throw result.error;
        saved = { id: result.data.id };
      }

      const sourcing = {
        product_id: saved.id,
        supplier_name: $("supplierName").value.trim() || null,
        supplier_url: $("supplierUrl").value.trim() || null,
        supplier_cost: $("supplierCost").value === ""
          ? null
          : Number($("supplierCost").value),
        internal_notes: $("internalNotes").value.trim() || null
      };

      const sourceResult = await supabase
        .from("product_sourcing")
        .upsert(sourcing, { onConflict: "product_id" });

      if (sourceResult.error) {
        throw new Error(
          "Product saved, but private sourcing details were not saved: " +
          sourceResult.error.message
        );
      }

      notice(
        "formNotice",
        "Product and private sourcing details saved successfully."
      );

      resetForm();
      await loadProducts();

    } catch (err) {
      notice("formNotice", err.message || "Could not save product.", true);

    } finally {
      button.disabled = false;
    }
  }

  async function toggleProduct(id) {
    const p = products.find(x => x.id === id);
    if (!p) return;

    const { error } = await supabase
      .from("products")
      .update({ is_active: !p.is_active })
      .eq("id", id);

    if (error) {
      notice("listNotice", error.message, true);
      return;
    }

    notice(
      "listNotice",
      `Product ${!p.is_active ? "published" : "hidden"} successfully.`
    );

    await loadProducts();
  }

  // CUSTOMER ORDERS

  async function loadOrders() {
    $("orderCards").innerHTML = '<p class="small">Loading orders...</p>';

    const { data, error } = await supabase
      .from("orders")
      .select(`
        id,
        product_sku,
        product_name,
        quantity,
        customer_name,
        phone,
        email,
        address_line,
        city,
        state,
        postal_code,
        customer_note,
        unit_price,
        total_amount,
        status,
        admin_note,
        created_at,
        meesho_order_id,
        meesho_order_status,
        meesho_tracking_url,
        expected_margin,
        received_margin,
        margin_payout_status,
        delivered_at,
        margin_received_at
      `)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) throw error;

    orders = data || [];
    renderOrders();
  }

  function updateOrderOverview() {
    const total = orders.length;
    const pending = orders.filter(o => ["Pending", "Confirmed"].includes(o.status)).length;
    const delivered = orders.filter(o => o.status === "Delivered").length;
    const expected = orders.reduce((sum, o) => sum + Number(o.expected_margin || 0), 0);
    const received = orders.reduce((sum, o) => sum + Number(o.received_margin || 0), 0);

    $("statTotalOrders").textContent = String(total);
    $("statPendingOrders").textContent = String(pending);
    $("statDeliveredOrders").textContent = String(delivered);
    $("statExpectedMargin").textContent = money(expected);
    $("statReceivedMargin").textContent = money(received);
    $("overviewCaption").textContent = `Based on ${total} order${total === 1 ? "" : "s"} currently loaded (maximum 100).`;
  }

  function getFilteredOrders() {
    const query = $("orderSearch").value.trim().toLowerCase();
    const status = $("orderStatusFilter").value;
    const payout = $("payoutStatusFilter").value;

    return orders.filter(o => {
      const searchable = [
        o.id, o.id?.slice(0, 8), o.customer_name, o.phone, o.email,
        o.product_name, o.product_sku, o.meesho_order_id,
        o.city, o.state, o.postal_code
      ].join(" ").toLowerCase();

      return (!query || searchable.includes(query)) &&
        (!status || o.status === status) &&
        (!payout || (o.margin_payout_status || "not_received") === payout);
    });
  }

  function renderOrders() {
    const host = $("orderCards");
    const filteredOrders = getFilteredOrders();
    updateOrderOverview();
    $("orderResultsCount").textContent = `Showing ${filteredOrders.length} of ${orders.length} loaded orders.`;
    if (!filteredOrders.length) {
      host.innerHTML = `<p class="small">${orders.length ? "No orders match these filters." : "No customer orders yet."}</p>`;
      return;
    }
    const statuses = ["Pending", "Confirmed", "Ordered from Meesho", "Shipped", "Delivered", "Cancelled"];
    const meeshoStatuses = ["not_placed", "placed", "shipped", "delivered", "returned", "cancelled"];
    const payoutStatuses = ["not_received", "pending", "received", "failed"];
    host.innerHTML = filteredOrders.map(o => {
      const p = products.find(x => x.sku === o.product_sku);
      const image = p?.image_url
        ? `<img class="admin-thumb" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(o.product_name || "Ordered product")}" loading="lazy" onerror="this.remove()">`
        : `<div class="admin-thumb admin-thumb-fallback">▧</div>`;
      const shortId = o.id.slice(0,8).toUpperCase();
      const address = [o.address_line,o.city,o.state,o.postal_code].filter(Boolean).join(", ");
      return `<article class="admin-order-card" data-order-card="${escapeHtml(o.id)}">
        <div class="admin-card-head"><div><strong>Order #${shortId}</strong><div class="small">${o.created_at ? new Date(o.created_at).toLocaleString("en-IN") : "Date unavailable"}</div></div><span class="status">${escapeHtml(o.status || "Pending")}</span></div>
        <div class="admin-customer">${image}<div><strong>${escapeHtml(o.customer_name || "Customer")}</strong><div class="small">${escapeHtml(o.phone || "Phone not provided")}</div><div class="small">${escapeHtml(o.email || "Email not provided")}</div></div></div>
        <div class="admin-details">
          <div class="admin-detail"><span>Delivery address</span><strong>${escapeHtml(address || "Not provided")}</strong>${o.customer_note ? `<div class="small">Note: ${escapeHtml(o.customer_note)}</div>` : ""}</div>
          <div class="admin-detail"><span>Product</span><strong>${escapeHtml(o.product_name || "Product")} × ${Number(o.quantity || 1)}</strong><div class="small">SKU: ${escapeHtml(o.product_sku || "—")}</div></div>
          <div class="admin-detail"><span>Order total</span><strong>${money(o.total_amount)}</strong><div class="small">Unit price: ${money(o.unit_price)}</div></div>
          <div class="admin-detail"><span>Meesho order</span><strong>${escapeHtml(o.meesho_order_id || "Not placed yet")}</strong><div class="small">${escapeHtml((o.meesho_order_status || "not_placed").replaceAll("_"," "))}</div>${o.meesho_tracking_url ? `<a href="${escapeHtml(o.meesho_tracking_url)}" target="_blank" rel="noopener">Open tracking ↗</a>` : ""}</div>
        </div>
        <div class="admin-order-controls">
          <div class="field"><label>BUSYKART status</label><select data-order-status="${escapeHtml(o.id)}">${statuses.map(v => `<option value="${escapeHtml(v)}" ${o.status === v ? "selected" : ""}>${escapeHtml(v)}</option>`).join("")}</select></div>
          <div class="field"><label>Payout status</label><select data-order-field="margin_payout_status" data-order-id="${escapeHtml(o.id)}">${payoutStatuses.map(v => `<option value="${v}" ${(o.margin_payout_status || "not_received") === v ? "selected" : ""}>${v.replace("_"," ").toUpperCase()}</option>`).join("")}</select></div>
          <div class="field"><label>Meesho order ID</label><input data-order-field="meesho_order_id" data-order-id="${escapeHtml(o.id)}" value="${escapeHtml(o.meesho_order_id || "")}" placeholder="Meesho order ID"></div>
          <div class="field"><label>Meesho status</label><select data-order-field="meesho_order_status" data-order-id="${escapeHtml(o.id)}">${meeshoStatuses.map(v => `<option value="${v}" ${(o.meesho_order_status || "not_placed") === v ? "selected" : ""}>${v.replaceAll("_"," ").toUpperCase()}</option>`).join("")}</select></div>
          <div class="field"><label>Tracking URL</label><input type="url" data-order-field="meesho_tracking_url" data-order-id="${escapeHtml(o.id)}" value="${escapeHtml(o.meesho_tracking_url || "")}" placeholder="https://..."></div>
          <div class="field"><label>Expected margin (₹)</label><input type="number" min="0" step="0.01" data-order-field="expected_margin" data-order-id="${escapeHtml(o.id)}" value="${o.expected_margin ?? ""}"></div>
          <div class="field"><label>Received margin (₹)</label><input type="number" min="0" step="0.01" data-order-field="received_margin" data-order-id="${escapeHtml(o.id)}" value="${o.received_margin ?? ""}"></div>
          <div class="field"><label>Delivered at</label><input type="datetime-local" data-order-field="delivered_at" data-order-id="${escapeHtml(o.id)}" value="${toDateTimeLocal(o.delivered_at)}"></div>
          <div class="field"><label>Margin received at</label><input type="datetime-local" data-order-field="margin_received_at" data-order-id="${escapeHtml(o.id)}" value="${toDateTimeLocal(o.margin_received_at)}"></div>
          <div class="field wide-control"><label>Internal admin note</label><input data-order-note="${escapeHtml(o.id)}" value="${escapeHtml(o.admin_note || "")}" maxlength="500" placeholder="Internal note"></div>
          <div class="actions wide-control"><button type="button" data-save-order="${escapeHtml(o.id)}">Save order updates</button><button type="button" class="danger" data-delete-order="${escapeHtml(o.id)}">Delete test order</button></div>
        </div>
      </article>`;
    }).join("");
    host.querySelectorAll("[data-save-order]").forEach(btn => btn.addEventListener("click", () => saveOrder(btn.dataset.saveOrder)));
    host.querySelectorAll("[data-delete-order]").forEach(btn => btn.addEventListener("click", () => deleteOrder(btn.dataset.deleteOrder)));
  }

  async function deleteOrder(id) {
    const order = orders.find(o => o.id === id);
    if (!order) return;
    const shortId = id.slice(0,8).toUpperCase();
    const typed = window.prompt(`Permanently delete this order? This cannot be undone.
Customer: ${order.customer_name || "Unknown"}
Order: ${shortId}

Only delete an order you have confirmed is a test order. Type ${shortId} to continue.`);
    if (typed !== shortId) {
      if (typed !== null) notice("ordersNotice", "Order deletion cancelled because the ID did not match.", true);
      return;
    }
    try {
      const { data: deleted, error } = await supabase.from("orders").delete().eq("id", id).select("id").maybeSingle();
      if (error) throw error;
      if (!deleted) throw new Error("No order was deleted. Your Supabase admin DELETE policy may be missing or the order may already be removed.");
      orders = orders.filter(o => o.id !== id);
      renderOrders();
      notice("ordersNotice", `Test order ${shortId} deleted.`);
    } catch (err) {
      notice("ordersNotice", `Could not delete order. ${err.message || "Check that your admin account has delete permission."}`, true);
    }
  }

  function csvCell(value) {
    let text = String(value ?? "");
    // Prevent spreadsheet formula execution when a cell begins with a formula marker.
    if (/^[=+@\-]/.test(text)) text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function exportOrdersCsv() {
    const rows = getFilteredOrders();
    if (!rows.length) {
      notice("ordersNotice", "There are no matching orders to export.", true);
      return;
    }

    const columns = [
      ["BUSYKART Order ID", o => o.id], ["Customer", o => o.customer_name],
      ["Phone", o => o.phone], ["Email", o => o.email], ["Address", o => o.address_line],
      ["City", o => o.city], ["State", o => o.state], ["PIN Code", o => o.postal_code],
      ["Product SKU", o => o.product_sku], ["Product", o => o.product_name],
      ["Quantity", o => o.quantity], ["Unit Price", o => o.unit_price],
      ["Total Amount", o => o.total_amount], ["BUSYKART Status", o => o.status],
      ["Admin Note", o => o.admin_note], ["Meesho Order ID", o => o.meesho_order_id],
      ["Meesho Status", o => o.meesho_order_status], ["Tracking URL", o => o.meesho_tracking_url],
      ["Expected Margin", o => o.expected_margin], ["Received Margin", o => o.received_margin],
      ["Payout Status", o => o.margin_payout_status], ["Placed At", o => o.created_at],
      ["Delivered At", o => o.delivered_at], ["Margin Received At", o => o.margin_received_at]
    ];

    const csv = [columns.map(c => csvCell(c[0])).join(","), ...rows.map(o => columns.map(c => csvCell(c[1](o))).join(","))].join("\r\n");
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `busykart-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    notice("ordersNotice", `Exported ${rows.length} order${rows.length === 1 ? "" : "s"} to CSV.`);
  }

  async function saveOrder(id) {
    const button = document.querySelector(
      `[data-save-order="${id}"]`
    );

    button.disabled = true;

    try {
      const getField = field => {
        const element = document.querySelector(
          `[data-order-field="${field}"][data-order-id="${id}"]`
        );

        if (!element) {
          throw new Error("Missing order field: " + field);
        }

        return element.value;
      };

      const expected = getField("expected_margin");
      const received = getField("received_margin");

      if (
        (expected !== "" &&
          (!Number.isFinite(Number(expected)) || Number(expected) < 0)) ||
        (received !== "" &&
          (!Number.isFinite(Number(received)) || Number(received) < 0))
      ) {
        throw new Error(
          "Please enter valid, non-negative margin amounts."
        );
      }

      const updates = {
        status: document.querySelector(
          `[data-order-status="${id}"]`
        ).value,

        admin_note: document.querySelector(
          `[data-order-note="${id}"]`
        ).value.trim() || null,

        meesho_order_id:
          getField("meesho_order_id").trim() || null,

        meesho_order_status:
          getField("meesho_order_status"),

        meesho_tracking_url:
          getField("meesho_tracking_url").trim() || null,

        expected_margin:
          expected === "" ? null : Number(expected),

        received_margin:
          received === "" ? null : Number(received),

        margin_payout_status:
          getField("margin_payout_status"),

        delivered_at:
          fromDateTimeLocal(getField("delivered_at")),

        margin_received_at:
          fromDateTimeLocal(getField("margin_received_at"))
      };

      const { error } = await supabase
        .from("orders")
        .update(updates)
        .eq("id", id);

      if (error) throw error;

      const order = orders.find(o => o.id === id);

      if (order) {
        Object.assign(order, updates);
      }

      notice(
        "ordersNotice",
        "Order and Meesho details saved successfully."
      );

    } catch (err) {
      notice(
        "ordersNotice",
        err.message || "Could not update order.",
        true
      );

    } finally {
      button.disabled = false;
    }
  }

  // AUTHENTICATION AND DASHBOARD

  async function showDashboard(session) {
    if (!session) {
      loginPanel.style.display = "block";
      dashboard.style.display = "none";
      return;
    }

    loginPanel.style.display = "none";
    dashboard.style.display = "block";

    try {
      await loadProducts();
      await loadOrders();

    } catch (err) {
      notice(
        "listNotice",
        "Could not load admin data: " + (err.message || err),
        true
      );
    }
  }

  async function init() {
    if (
      !cfg.supabaseUrl ||
      !cfg.supabasePublishableKey ||
      !window.supabase?.createClient
    ) {
      $("setupWarning").classList.remove("hidden");
      loginPanel.classList.add("hidden");
      return;
    }

    supabase = window.supabase.createClient(
      cfg.supabaseUrl,
      cfg.supabasePublishableKey
    );

    const {
      data: { session }
    } = await supabase.auth.getSession();

    await showDashboard(session);

    supabase.auth.onAuthStateChange((_event, session) => {
      showDashboard(session);
    });
  }

  // EVENT LISTENERS

  $("forgotPasswordButton").addEventListener("click", async () => {
    clearNotice("loginNotice");

    if (!supabase) {
      notice("loginNotice", "Supabase is not initialized. Please refresh and try again.", true);
      return;
    }

    const email = $("email").value.trim();
    if (!email) {
      notice("loginNotice", "Enter your admin email address first, then select Forgot password?", true);
      $("email").focus();
      return;
    }

    const button = $("forgotPasswordButton");
    button.disabled = true;
    button.textContent = "Sending recovery email...";

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + "/reset-password.html"
      });

      if (error) throw error;

      notice(
        "loginNotice",
        "If an account exists for this email, Supabase has sent a password recovery link. Open the newest email on this device. The link should open the BUSYKART Reset Password page, not the storefront homepage."
      );
    } catch (err) {
      notice("loginNotice", err.message || "Could not send the recovery email.", true);
    } finally {
      button.disabled = false;
      button.textContent = "Forgot password?";
    }
  });

  $("loginForm").addEventListener("submit", async e => {
    e.preventDefault();

    clearNotice("loginNotice");
    $("loginButton").disabled = true;

    try {
      if (!supabase) {
        throw new Error("Supabase is not initialized. Check config.js.");
      }

      const { error } = await supabase.auth.signInWithPassword({
        email: $("email").value.trim(),
        password: $("password").value
      });

      if (error) {
        notice("loginNotice", error.message, true);
      }

    } catch (err) {
      notice("loginNotice", err.message || "Login failed.", true);

    } finally {
      $("loginButton").disabled = false;
    }
  });

  $("logoutButton").addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) notice("loginNotice", error.message, true);
  });

  $("productForm").addEventListener("submit", saveProduct);
  $("resetButton").addEventListener("click", resetForm);

  $("refreshButton").addEventListener("click", async () => {
    try {
      await loadProducts();
      notice("listNotice", "Catalogue refreshed.");
    } catch (err) {
      notice("listNotice", err.message, true);
    }
  });

  $("refreshOrdersButton").addEventListener("click", async () => {
    try {
      await loadOrders();
      notice("ordersNotice", "Orders refreshed.");
    } catch (err) {
      notice("ordersNotice", err.message, true);
    }
  });

  $("productSearch").addEventListener("input", renderProducts);
  $("orderSearch").addEventListener("input", renderOrders);
  $("orderStatusFilter").addEventListener("change", renderOrders);
  $("payoutStatusFilter").addEventListener("change", renderOrders);

  $("clearOrderFilters").addEventListener("click", () => {
    $("orderSearch").value = "";
    $("orderStatusFilter").value = "";
    $("payoutStatusFilter").value = "";
    renderOrders();
  });

  $("exportOrdersButton").addEventListener("click", exportOrdersCsv);

  $("sellingPrice").addEventListener("input", updateProfit);
  $("supplierCost").addEventListener("input", updateProfit);

  init();

})();

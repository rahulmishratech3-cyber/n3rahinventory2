import type { DatabaseState } from './store.ts';

function sqlStr(val: string | null | undefined): string {
  if (val === null || val === undefined) return 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

function sqlNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'NULL';
  return String(val);
}

function sqlBool(val: boolean): string {
  return val ? 'TRUE' : 'FALSE';
}

export function generatePostgresSchemaDDL(): string {
  return `-- =============================================================================
-- N3RAH BOOK - PostgreSQL Schema DDL (15 Normalized Tables)
-- Compatible with PostgreSQL 14+ / Cloud SQL for PostgreSQL
-- =============================================================================

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(80) NOT NULL UNIQUE,
  email VARCHAR(160) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'user',
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS company_profile (
  id SERIAL PRIMARY KEY,
  company_name VARCHAR(200) NOT NULL,
  gstin VARCHAR(20),
  pan VARCHAR(15),
  udyam_reg VARCHAR(40),
  address TEXT,
  city VARCHAR(80),
  state VARCHAR(80),
  state_code VARCHAR(4),
  pincode VARCHAR(12),
  phone VARCHAR(40),
  email VARCHAR(160),
  bank_name VARCHAR(120),
  account_number VARCHAR(60),
  ifsc_code VARCHAR(20),
  branch_name VARCHAR(120),
  upi_id VARCHAR(120),
  qr_mode VARCHAR(20) DEFAULT 'bank_ifsc',
  invoice_terms TEXT,
  invoice_prefix VARCHAR(30) DEFAULT 'NB/26-27/',
  logo_data_url TEXT,
  watermark_data_url TEXT,
  watermark_opacity NUMERIC(4,2) DEFAULT 0.10
);

ALTER TABLE company_profile ADD COLUMN IF NOT EXISTS upi_id VARCHAR(120);
ALTER TABLE company_profile ADD COLUMN IF NOT EXISTS qr_mode VARCHAR(20) DEFAULT 'bank_ifsc';
ALTER TABLE company_profile ADD COLUMN IF NOT EXISTS logo_data_url TEXT;
ALTER TABLE company_profile ADD COLUMN IF NOT EXISTS watermark_data_url TEXT;
ALTER TABLE company_profile ADD COLUMN IF NOT EXISTS watermark_opacity NUMERIC(4,2) DEFAULT 0.10;

CREATE TABLE IF NOT EXISTS fiscal_years (
  id SERIAL PRIMARY KEY,
  label VARCHAR(30) NOT NULL UNIQUE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  closed_total_revenue NUMERIC(14,2),
  closed_total_purchases NUMERIC(14,2),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS contacts (
  id SERIAL PRIMARY KEY,
  type VARCHAR(20) NOT NULL CHECK (type IN ('Customer', 'Supplier')),
  name VARCHAR(200) NOT NULL,
  contact_person VARCHAR(120),
  phone VARCHAR(40),
  email VARCHAR(160),
  gstin VARCHAR(20),
  pan VARCHAR(15),
  billing_address TEXT,
  place_of_supply VARCHAR(80) NOT NULL,
  state_code VARCHAR(4) NOT NULL,
  opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  running_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS items (
  id SERIAL PRIMARY KEY,
  sku VARCHAR(64) NOT NULL UNIQUE,
  barcode VARCHAR(64),
  name VARCHAR(240) NOT NULL,
  category VARCHAR(100),
  hsn_code VARCHAR(20),
  unit VARCHAR(16) NOT NULL DEFAULT 'PCS',
  cost_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  selling_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  current_stock NUMERIC(14,3) NOT NULL DEFAULT 0,
  reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0,
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 18,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_orders (
  id SERIAL PRIMARY KEY,
  invoice_number VARCHAR(50) NOT NULL UNIQUE,
  fiscal_year_id INTEGER REFERENCES fiscal_years(id),
  contact_id INTEGER REFERENCES contacts(id),
  customer_name VARCHAR(200) NOT NULL,
  customer_gstin VARCHAR(20),
  place_of_supply VARCHAR(80) NOT NULL,
  state_code VARCHAR(4) NOT NULL,
  invoice_type VARCHAR(10) NOT NULL DEFAULT 'B2B',
  tax_mode VARCHAR(10) NOT NULL DEFAULT 'INTRA',
  invoice_date DATE NOT NULL,
  due_date DATE,
  vehicle_number VARCHAR(40),
  eway_bill_number VARCHAR(50),
  po_reference VARCHAR(80),
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  cgst_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  sgst_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  igst_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  freight NUMERIC(14,2) NOT NULL DEFAULT 0,
  round_off NUMERIC(10,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  payment_status VARCHAR(20) NOT NULL DEFAULT 'Unpaid',
  amount_in_words TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_order_items (
  id SERIAL PRIMARY KEY,
  sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id),
  sku VARCHAR(64),
  item_name VARCHAR(240) NOT NULL,
  hsn_code VARCHAR(20),
  unit VARCHAR(16),
  quantity NUMERIC(14,3) NOT NULL,
  rate NUMERIC(14,2) NOT NULL,
  taxable_value NUMERIC(14,2) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL,
  cgst_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  sgst_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  igst_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id SERIAL PRIMARY KEY,
  po_number VARCHAR(50) NOT NULL UNIQUE,
  fiscal_year_id INTEGER REFERENCES fiscal_years(id),
  contact_id INTEGER REFERENCES contacts(id),
  supplier_name VARCHAR(200) NOT NULL,
  supplier_gstin VARCHAR(20),
  place_of_supply VARCHAR(80),
  order_date DATE NOT NULL,
  expected_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'Ordered',
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  cgst_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  sgst_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  igst_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  freight NUMERIC(14,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  payment_status VARCHAR(20) NOT NULL DEFAULT 'Unpaid',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id SERIAL PRIMARY KEY,
  purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id),
  sku VARCHAR(64),
  item_name VARCHAR(240) NOT NULL,
  hsn_code VARCHAR(20),
  unit VARCHAR(16),
  quantity NUMERIC(14,3) NOT NULL,
  rate NUMERIC(14,2) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL,
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_pos (
  id SERIAL PRIMARY KEY,
  customer_po_number VARCHAR(80) NOT NULL,
  fiscal_year_id INTEGER REFERENCES fiscal_years(id),
  contact_id INTEGER REFERENCES contacts(id),
  customer_name VARCHAR(200) NOT NULL,
  po_date DATE NOT NULL,
  delivery_date DATE,
  status VARCHAR(30) NOT NULL DEFAULT 'Open',
  total_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  source VARCHAR(30) NOT NULL DEFAULT 'Manual',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_po_items (
  id SERIAL PRIMARY KEY,
  customer_po_id INTEGER NOT NULL REFERENCES customer_pos(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id),
  sku VARCHAR(64),
  item_name VARCHAR(240) NOT NULL,
  hsn_code VARCHAR(20),
  unit VARCHAR(16),
  ordered_qty NUMERIC(14,3) NOT NULL,
  dispatched_qty NUMERIC(14,3) NOT NULL DEFAULT 0,
  rate NUMERIC(14,2) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 18
);

CREATE TABLE IF NOT EXISTS customer_po_dispatches (
  id SERIAL PRIMARY KEY,
  customer_po_id INTEGER NOT NULL REFERENCES customer_pos(id) ON DELETE CASCADE,
  dispatch_number VARCHAR(50) NOT NULL,
  dispatch_date DATE NOT NULL,
  vehicle_number VARCHAR(40),
  sales_order_id INTEGER REFERENCES sales_orders(id),
  invoice_number VARCHAR(50),
  notes TEXT,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb
);

ALTER TABLE customer_po_dispatches ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(50);

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id SERIAL PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  sku VARCHAR(64),
  item_name VARCHAR(240),
  unit VARCHAR(16) DEFAULT 'PCS',
  adjustment_type VARCHAR(10) NOT NULL CHECK (adjustment_type IN ('IN', 'OUT')),
  reason VARCHAR(60) NOT NULL,
  quantity_change NUMERIC(14,3) NOT NULL,
  stock_before NUMERIC(14,3) NOT NULL,
  stock_after NUMERIC(14,3) NOT NULL,
  reference_code VARCHAR(80),
  notes TEXT,
  created_by VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE stock_adjustments ADD COLUMN IF NOT EXISTS unit VARCHAR(16) DEFAULT 'PCS';

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  receipt_number VARCHAR(50) NOT NULL UNIQUE,
  fiscal_year_id INTEGER REFERENCES fiscal_years(id),
  direction VARCHAR(10) NOT NULL CHECK (direction IN ('IN', 'OUT')),
  contact_id INTEGER REFERENCES contacts(id),
  contact_name VARCHAR(200),
  order_type VARCHAR(20) NOT NULL,
  order_id INTEGER,
  order_number VARCHAR(60),
  payment_date DATE NOT NULL,
  amount NUMERIC(14,2) NOT NULL,
  mode VARCHAR(30) NOT NULL,
  reference_no VARCHAR(100),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS processed_email_pos (
  id SERIAL PRIMARY KEY,
  email_subject TEXT,
  sender_email VARCHAR(160),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  extracted_po_number VARCHAR(80),
  extracted_customer_name VARCHAR(200),
  matched_contact_id INTEGER REFERENCES contacts(id),
  extracted_po_date DATE,
  extracted_delivery_date DATE,
  extracted_total NUMERIC(14,2),
  extracted_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence VARCHAR(40),
  status VARCHAR(30) NOT NULL DEFAULT 'Pending Review',
  imported_customer_po_id INTEGER REFERENCES customer_pos(id),
  raw_snippet TEXT
);

ALTER TABLE processed_email_pos ADD COLUMN IF NOT EXISTS matched_contact_id INTEGER;
ALTER TABLE processed_email_pos ADD COLUMN IF NOT EXISTS extracted_delivery_date DATE;
`;
}

export function generatePostgresSyncSql(state: DatabaseState): string {
  const lines: string[] = [
    generatePostgresSchemaDDL(),
    '',
    '-- =============================================================================',
    `-- N3RAH BOOK - Idempotent PostgreSQL Data Sync (${new Date().toISOString()})`,
    '-- Safe to execute repeatedly against your existing PostgreSQL database.',
    '-- =============================================================================',
    'BEGIN;',
    '',
  ];

  // Users
  for (const u of state.users) {
    lines.push(
      `INSERT INTO users (id, username, email, full_name, role, password_hash, is_active, last_login_at, created_at) VALUES (${sqlNum(u.id)}, ${sqlStr(u.username)}, ${sqlStr(u.email)}, ${sqlStr(u.fullName)}, ${sqlStr(u.role)}, ${sqlStr(u.passwordHash || '')}, ${sqlBool(u.isActive)}, ${sqlStr(u.lastLoginAt)}, ${sqlStr(u.createdAt)}) ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, email = EXCLUDED.email, full_name = EXCLUDED.full_name, role = EXCLUDED.role, is_active = EXCLUDED.is_active, last_login_at = EXCLUDED.last_login_at;`,
    );
  }

  // Company profile
  const c = state.companyProfile;
  lines.push(
    `INSERT INTO company_profile (id, company_name, gstin, pan, udyam_reg, address, city, state, state_code, pincode, phone, email, bank_name, account_number, ifsc_code, branch_name, upi_id, qr_mode, invoice_terms, invoice_prefix, logo_data_url, watermark_data_url, watermark_opacity) VALUES (${sqlNum(c.id)}, ${sqlStr(c.companyName)}, ${sqlStr(c.gstin)}, ${sqlStr(c.pan)}, ${sqlStr(c.udyamReg)}, ${sqlStr(c.address)}, ${sqlStr(c.city)}, ${sqlStr(c.state)}, ${sqlStr(c.stateCode)}, ${sqlStr(c.pincode)}, ${sqlStr(c.phone)}, ${sqlStr(c.email)}, ${sqlStr(c.bankName)}, ${sqlStr(c.accountNumber)}, ${sqlStr(c.ifscCode)}, ${sqlStr(c.branchName)}, ${sqlStr(c.upiId || '')}, ${sqlStr(c.qrMode || 'bank_ifsc')}, ${sqlStr(c.invoiceTerms)}, ${sqlStr(c.invoicePrefix)}, ${sqlStr(c.logoDataUrl || '')}, ${sqlStr(c.watermarkDataUrl || '')}, ${sqlNum(c.watermarkOpacity ?? 0.1)}) ON CONFLICT (id) DO UPDATE SET company_name = EXCLUDED.company_name, gstin = EXCLUDED.gstin, pan = EXCLUDED.pan, udyam_reg = EXCLUDED.udyam_reg, address = EXCLUDED.address, state = EXCLUDED.state, state_code = EXCLUDED.state_code, bank_name = EXCLUDED.bank_name, account_number = EXCLUDED.account_number, ifsc_code = EXCLUDED.ifsc_code, upi_id = EXCLUDED.upi_id, qr_mode = EXCLUDED.qr_mode, invoice_terms = EXCLUDED.invoice_terms, logo_data_url = EXCLUDED.logo_data_url, watermark_data_url = EXCLUDED.watermark_data_url, watermark_opacity = EXCLUDED.watermark_opacity;`,
  );

  // Fiscal years
  for (const fy of state.fiscalYears) {
    lines.push(
      `INSERT INTO fiscal_years (id, label, start_date, end_date, is_active, is_closed, closed_total_revenue, closed_total_purchases, closed_at) VALUES (${sqlNum(fy.id)}, ${sqlStr(fy.label)}, ${sqlStr(fy.startDate)}, ${sqlStr(fy.endDate)}, ${sqlBool(fy.isActive)}, ${sqlBool(fy.isClosed)}, ${sqlNum(fy.closedTotalRevenue)}, ${sqlNum(fy.closedTotalPurchases)}, ${sqlStr(fy.closedAt)}) ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active, is_closed = EXCLUDED.is_closed, closed_total_revenue = EXCLUDED.closed_total_revenue, closed_total_purchases = EXCLUDED.closed_total_purchases;`,
    );
  }

  // Contacts
  for (const ct of state.contacts) {
    lines.push(
      `INSERT INTO contacts (id, type, name, contact_person, phone, email, gstin, pan, billing_address, place_of_supply, state_code, opening_balance, running_balance, created_at) VALUES (${sqlNum(ct.id)}, ${sqlStr(ct.type)}, ${sqlStr(ct.name)}, ${sqlStr(ct.contactPerson)}, ${sqlStr(ct.phone)}, ${sqlStr(ct.email)}, ${sqlStr(ct.gstin)}, ${sqlStr(ct.pan)}, ${sqlStr(ct.billingAddress)}, ${sqlStr(ct.placeOfSupply)}, ${sqlStr(ct.stateCode)}, ${sqlNum(ct.openingBalance)}, ${sqlNum(ct.runningBalance)}, ${sqlStr(ct.createdAt)}) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, gstin = EXCLUDED.gstin, place_of_supply = EXCLUDED.place_of_supply, state_code = EXCLUDED.state_code, running_balance = EXCLUDED.running_balance;`,
    );
  }

  // Items
  for (const it of state.items) {
    lines.push(
      `INSERT INTO items (id, sku, barcode, name, category, hsn_code, unit, cost_price, selling_price, current_stock, reorder_level, gst_rate, created_at) VALUES (${sqlNum(it.id)}, ${sqlStr(it.sku)}, ${sqlStr(it.barcode)}, ${sqlStr(it.name)}, ${sqlStr(it.category)}, ${sqlStr(it.hsnCode)}, ${sqlStr(it.unit)}, ${sqlNum(it.costPrice)}, ${sqlNum(it.sellingPrice)}, ${sqlNum(it.currentStock)}, ${sqlNum(it.reorderLevel)}, ${sqlNum(it.gstRate)}, ${sqlStr(it.createdAt)}) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, cost_price = EXCLUDED.cost_price, selling_price = EXCLUDED.selling_price, current_stock = EXCLUDED.current_stock, reorder_level = EXCLUDED.reorder_level, gst_rate = EXCLUDED.gst_rate;`,
    );
  }

  // Sales Orders & Items
  for (const so of state.salesOrders) {
    lines.push(
      `INSERT INTO sales_orders (id, invoice_number, fiscal_year_id, contact_id, customer_name, customer_gstin, place_of_supply, state_code, invoice_type, tax_mode, invoice_date, due_date, vehicle_number, eway_bill_number, po_reference, subtotal, cgst_total, sgst_total, igst_total, freight, round_off, grand_total, paid_amount, payment_status, amount_in_words, notes, created_at) VALUES (${sqlNum(so.id)}, ${sqlStr(so.invoiceNumber)}, ${sqlNum(so.fiscalYearId)}, ${sqlNum(so.contactId)}, ${sqlStr(so.customerName)}, ${sqlStr(so.customerGstin)}, ${sqlStr(so.placeOfSupply)}, ${sqlStr(so.stateCode)}, ${sqlStr(so.invoiceType)}, ${sqlStr(so.taxMode)}, ${sqlStr(so.invoiceDate)}, ${sqlStr(so.dueDate)}, ${sqlStr(so.vehicleNumber)}, ${sqlStr(so.ewayBillNumber)}, ${sqlStr(so.poReference)}, ${sqlNum(so.subtotal)}, ${sqlNum(so.cgstTotal)}, ${sqlNum(so.sgstTotal)}, ${sqlNum(so.igstTotal)}, ${sqlNum(so.freight)}, ${sqlNum(so.roundOff)}, ${sqlNum(so.grandTotal)}, ${sqlNum(so.paidAmount)}, ${sqlStr(so.paymentStatus)}, ${sqlStr(so.amountInWords)}, ${sqlStr(so.notes)}, ${sqlStr(so.createdAt)}) ON CONFLICT (id) DO UPDATE SET paid_amount = EXCLUDED.paid_amount, payment_status = EXCLUDED.payment_status;`,
    );
    for (const line of so.items) {
      lines.push(
        `INSERT INTO sales_order_items (id, sales_order_id, item_id, sku, item_name, hsn_code, unit, quantity, rate, taxable_value, gst_rate, cgst_amount, sgst_amount, igst_amount, line_total) VALUES (${sqlNum(line.id)}, ${sqlNum(so.id)}, ${sqlNum(line.itemId)}, ${sqlStr(line.sku)}, ${sqlStr(line.itemName)}, ${sqlStr(line.hsnCode)}, ${sqlStr(line.unit)}, ${sqlNum(line.quantity)}, ${sqlNum(line.rate)}, ${sqlNum(line.taxableValue)}, ${sqlNum(line.gstRate)}, ${sqlNum(line.cgstAmount)}, ${sqlNum(line.sgstAmount)}, ${sqlNum(line.igstAmount)}, ${sqlNum(line.lineTotal)}) ON CONFLICT (id) DO NOTHING;`,
      );
    }
  }

  // Purchase Orders & Items
  for (const po of state.purchaseOrders) {
    lines.push(
      `INSERT INTO purchase_orders (id, po_number, fiscal_year_id, contact_id, supplier_name, supplier_gstin, place_of_supply, order_date, expected_date, status, subtotal, cgst_total, sgst_total, igst_total, freight, grand_total, paid_amount, payment_status, notes, created_at) VALUES (${sqlNum(po.id)}, ${sqlStr(po.poNumber)}, ${sqlNum(po.fiscalYearId)}, ${sqlNum(po.contactId)}, ${sqlStr(po.supplierName)}, ${sqlStr(po.supplierGstin)}, ${sqlStr(po.placeOfSupply)}, ${sqlStr(po.orderDate)}, ${sqlStr(po.expectedDate)}, ${sqlStr(po.status)}, ${sqlNum(po.subtotal)}, ${sqlNum(po.cgstTotal)}, ${sqlNum(po.sgstTotal)}, ${sqlNum(po.igstTotal)}, ${sqlNum(po.freight)}, ${sqlNum(po.grandTotal)}, ${sqlNum(po.paidAmount)}, ${sqlStr(po.paymentStatus)}, ${sqlStr(po.notes)}, ${sqlStr(po.createdAt)}) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, paid_amount = EXCLUDED.paid_amount, payment_status = EXCLUDED.payment_status;`,
    );
    for (const line of po.items) {
      lines.push(
        `INSERT INTO purchase_order_items (id, purchase_order_id, item_id, sku, item_name, hsn_code, unit, quantity, rate, gst_rate, tax_amount, line_total) VALUES (${sqlNum(line.id)}, ${sqlNum(po.id)}, ${sqlNum(line.itemId)}, ${sqlStr(line.sku)}, ${sqlStr(line.itemName)}, ${sqlStr(line.hsnCode)}, ${sqlStr(line.unit)}, ${sqlNum(line.quantity)}, ${sqlNum(line.rate)}, ${sqlNum(line.gstRate)}, ${sqlNum(line.taxAmount)}, ${sqlNum(line.lineTotal)}) ON CONFLICT (id) DO NOTHING;`,
      );
    }
  }

  // Customer POs, Items, and Dispatches
  for (const cpo of state.customerPos) {
    lines.push(
      `INSERT INTO customer_pos (id, customer_po_number, fiscal_year_id, contact_id, customer_name, po_date, delivery_date, status, total_value, source, notes, created_at) VALUES (${sqlNum(cpo.id)}, ${sqlStr(cpo.customerPoNumber)}, ${sqlNum(cpo.fiscalYearId)}, ${sqlNum(cpo.contactId)}, ${sqlStr(cpo.customerName)}, ${sqlStr(cpo.poDate)}, ${sqlStr(cpo.deliveryDate)}, ${sqlStr(cpo.status)}, ${sqlNum(cpo.totalValue)}, ${sqlStr(cpo.source)}, ${sqlStr(cpo.notes)}, ${sqlStr(cpo.createdAt)}) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;`,
    );
    for (const line of cpo.items) {
      lines.push(
        `INSERT INTO customer_po_items (id, customer_po_id, item_id, sku, item_name, hsn_code, unit, ordered_qty, dispatched_qty, rate, gst_rate) VALUES (${sqlNum(line.id)}, ${sqlNum(cpo.id)}, ${sqlNum(line.itemId)}, ${sqlStr(line.sku)}, ${sqlStr(line.itemName)}, ${sqlStr(line.hsnCode)}, ${sqlStr(line.unit)}, ${sqlNum(line.orderedQty)}, ${sqlNum(line.dispatchedQty)}, ${sqlNum(line.rate)}, ${sqlNum(line.gstRate)}) ON CONFLICT (id) DO UPDATE SET dispatched_qty = EXCLUDED.dispatched_qty;`,
      );
    }
    for (const dsp of cpo.dispatches) {
      lines.push(
        `INSERT INTO customer_po_dispatches (id, customer_po_id, dispatch_number, dispatch_date, vehicle_number, sales_order_id, invoice_number, notes, items_json) VALUES (${sqlNum(dsp.id)}, ${sqlNum(cpo.id)}, ${sqlStr(dsp.dispatchNumber)}, ${sqlStr(dsp.dispatchDate)}, ${sqlStr(dsp.vehicleNumber)}, ${sqlNum(dsp.salesOrderId)}, ${sqlStr(dsp.invoiceNumber)}, ${sqlStr(dsp.notes)}, ${sqlStr(JSON.stringify(dsp.items))}::jsonb) ON CONFLICT (id) DO UPDATE SET invoice_number = EXCLUDED.invoice_number, notes = EXCLUDED.notes, items_json = EXCLUDED.items_json;`,
      );
    }
  }

  // Stock Adjustments
  for (const adj of state.stockAdjustments) {
    lines.push(
      `INSERT INTO stock_adjustments (id, item_id, sku, item_name, unit, adjustment_type, reason, quantity_change, stock_before, stock_after, reference_code, notes, created_by, created_at) VALUES (${sqlNum(adj.id)}, ${sqlNum(adj.itemId)}, ${sqlStr(adj.sku)}, ${sqlStr(adj.itemName)}, ${sqlStr(adj.unit || 'PCS')}, ${sqlStr(adj.adjustmentType)}, ${sqlStr(adj.reason)}, ${sqlNum(adj.quantityChange)}, ${sqlNum(adj.stockBefore)}, ${sqlNum(adj.stockAfter)}, ${sqlStr(adj.referenceCode)}, ${sqlStr(adj.notes)}, ${sqlStr(adj.createdBy)}, ${sqlStr(adj.createdAt)}) ON CONFLICT (id) DO NOTHING;`,
    );
  }

  // Payments
  for (const pay of state.payments) {
    lines.push(
      `INSERT INTO payments (id, receipt_number, fiscal_year_id, direction, contact_id, contact_name, order_type, order_id, order_number, payment_date, amount, mode, reference_no, notes, created_at) VALUES (${sqlNum(pay.id)}, ${sqlStr(pay.receiptNumber)}, ${sqlNum(pay.fiscalYearId)}, ${sqlStr(pay.direction)}, ${sqlNum(pay.contactId)}, ${sqlStr(pay.contactName)}, ${sqlStr(pay.orderType)}, ${sqlNum(pay.orderId)}, ${sqlStr(pay.orderNumber)}, ${sqlStr(pay.paymentDate)}, ${sqlNum(pay.amount)}, ${sqlStr(pay.mode)}, ${sqlStr(pay.referenceNo)}, ${sqlStr(pay.notes)}, ${sqlStr(pay.createdAt)}) ON CONFLICT (id) DO NOTHING;`,
    );
  }

  // Processed Email POs
  for (const ep of state.processedEmailPos) {
    lines.push(
      `INSERT INTO processed_email_pos (id, email_subject, sender_email, received_at, extracted_po_number, extracted_customer_name, matched_contact_id, extracted_po_date, extracted_delivery_date, extracted_total, extracted_items_json, confidence, status, imported_customer_po_id, raw_snippet) VALUES (${sqlNum(ep.id)}, ${sqlStr(ep.emailSubject)}, ${sqlStr(ep.senderEmail)}, ${sqlStr(ep.receivedAt)}, ${sqlStr(ep.extractedPoNumber)}, ${sqlStr(ep.extractedCustomerName)}, ${sqlNum(ep.matchedContactId)}, ${sqlStr(ep.extractedPoDate)}, ${sqlStr(ep.extractedDeliveryDate)}, ${sqlNum(ep.extractedTotal)}, ${sqlStr(JSON.stringify(ep.extractedItems || []))}::jsonb, ${sqlStr(ep.confidence)}, ${sqlStr(ep.status)}, ${sqlNum(ep.importedCustomerPoId)}, ${sqlStr(ep.rawSnippet)}) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, imported_customer_po_id = EXCLUDED.imported_customer_po_id;`,
    );
  }

  lines.push('', 'COMMIT;', '');
  return lines.join('\n');
}

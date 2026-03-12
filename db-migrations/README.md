Index creation for s_inv

If queries against `${schema}.s_inv` (by `form`, `serial`, `seq`) are slow, create a composite index on `(form, serial, seq)` for the specific schema.

Example SQL (replace `i0104128565999` with your schema):

```
CREATE INDEX idx_s_inv_form_serial_seq
ON i0104128565999.s_inv (form, serial, seq);
```

You can run the included Node script to create the index for any schema:

Windows / PowerShell:

```powershell
cd einvoice-tool
setx DB_HOST "your-db-host"
setx DB_PORT "3306"
setx DB_USER "dbuser"
setx DB_PASSWORD "dbpass"
node scripts/create_index_for_schema.js i0104128565999
```

Or run directly with env vars in one line (Linux/macOS/PowerShell):

```bash
DB_HOST=127.0.0.1 DB_PORT=3306 DB_USER=root DB_PASSWORD=pass node einvoice-tool/scripts/create_index_for_schema.js i0104128565999
```

Notes:
- Creating the index may take time on large tables and will use additional disk space.
- Ensure you run this against the correct schema (the code builds schemas as `i` + MST without dashes).

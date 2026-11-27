# Vietnamese administrative units (post-2025 structure)

| Field | Value |
|---|---|
| File | `vn-admin-units-v5.2.0.json` (unchanged copy) |
| Upstream | [ThangLeQuoc/vietnamese-provinces-database](https://github.com/ThangLeQuoc/vietnamese-provinces-database), `json/vn_only_simplified_json_generated_data_vn_units_minified.json` on `master`, dataset release v5.2.0 |
| Upstream source | General Statistics Office administrative-units catalogue (danhmuchanhchinh.nso.gov.vn), per Decision 19/2025/QĐ-TTg and later resolutions. The upstream project is not affiliated with the government. |
| Licence | MIT, Copyright (c) 2021 Thang Le Quoc — see `LICENSE-vietnamese-provinces-database` |
| Downloaded | 2026-11-27, with the founder's approval |
| SHA-256 | `1c2c0a3e2e204fc39b4624cf9c5c6ae116761385bfd2a092599400e7ac4c0eaa` |
| Content (checked on download) | 34 provinces, 3,321 wards; 2-digit province codes, 5-digit ward codes; no duplicate codes; every ward's `ProvinceCode` matches its parent |
| Readiness | **NOT_VERIFIED** — not yet compared with the official Government publication. The founder marks it VERIFIED after a check |

Shape: `[{ Code, FullName, PostalCodePrefix, Wards: [{ Code, FullName, ProvinceCode, PostalCode }] }]`.

Load it into a database with `npm run db:load-admin-units` (admin connection). Loading the same version twice is a no-op; loading a file whose checksum differs for an existing version is refused.

"""Exercise numeric processing, order totals and an Excel round-trip offline."""

from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import openpyxl
import pandas as pd


def main() -> None:
    orders = pd.DataFrame(
        {
            "order_id": ["OMA-001", "OMA-002"],
            "quantity": [2, 3],
            "unit_price_cents": [1250, 800],
        }
    )
    orders["total_cents"] = (
        orders["quantity"] * orders["unit_price_cents"]
    )
    assert np.array_equal(orders["total_cents"].to_numpy(), [2500, 2400])
    assert int(orders["total_cents"].sum()) == 4900

    with TemporaryDirectory(prefix="oma-business-") as directory:
        workbook_path = Path(directory) / "orders.xlsx"
        orders.to_excel(workbook_path, index=False, engine="openpyxl")
        restored = pd.read_excel(workbook_path, engine="openpyxl")
        pd.testing.assert_frame_equal(orders, restored)

        workbook = openpyxl.load_workbook(workbook_path, read_only=True)
        try:
            assert workbook.active.max_row == 3
            assert workbook.active["D3"].value == 2400
        finally:
            workbook.close()

    print(
        "OMA Python business smoke passed: "
        f"numpy={np.__version__}, pandas={pd.__version__}, "
        f"openpyxl={openpyxl.__version__}"
    )


if __name__ == "__main__":
    main()

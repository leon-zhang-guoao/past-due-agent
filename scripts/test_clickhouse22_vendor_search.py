#!/usr/bin/env python3
"""Run the Vendor name regressions on native ClickHouse 22.8.21.38."""
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_clickhouse22_current import BINARY, NativeSession
import test_sql_fixtures as fixtures
from test_vendor_name_search import SearchSQL


class ClickHouse22VendorSearch(SearchSQL):
    __unittest_skip__ = not bool(BINARY)
    __unittest_skip_why__ = 'CLICKHOUSE22_BIN missing; 22.8 compatibility NOT VERIFIED'

    @classmethod
    def setUpClass(cls):
        result = subprocess.run([BINARY, 'local', '--query', 'SELECT version()'],
                                capture_output=True, text=True, check=True)
        if result.stdout.strip() != '22.8.21.38':
            raise RuntimeError('Expected ClickHouse 22.8.21.38, got ' + result.stdout.strip())
        with patch.object(fixtures, 'session', SimpleNamespace(Session=NativeSession)):
            super().setUpClass()


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(ClickHouse22VendorSearch)
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())

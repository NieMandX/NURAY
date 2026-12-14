import unittest
import numpy as np
from waterfront import floating_mask


class WaterfrontAssets(unittest.TestCase):
    def test_select_whole_floating_models_only(self):
        chunk = dict(category='landmark', sourceObjectRanges=[
            dict(first=i, count=20) for i in range(0, 60, 20)])
        materials = [dict(name=name) for name in ('prichald_small.001', 'electricship', 'house')]
        indices = np.r_[np.zeros(10, int), np.ones(10, int), np.full(20, 2), np.ones(20, int)]
        over_water = np.r_[False, np.ones(39, bool), np.zeros(20, bool)]
        moved = floating_mask(chunk, indices, materials, over_water)
        # A ramp touches the shore. A building overlaps water. The second
        # ship uses the same material but sits in a separate inland basin.
        np.testing.assert_array_equal(moved, np.arange(60) < 20)
        self.assertFalse(floating_mask(dict(chunk, category='building'), indices, materials, over_water).any())


if __name__ == '__main__':
    unittest.main()

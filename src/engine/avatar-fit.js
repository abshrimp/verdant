// Fixed-avatar fit corrections for AvatarSample_D.
// The underwear is painted on the body mesh only millimetres inside the skirt. Big
// hip flexion (sprinting, sword lunges) and the skirt's spring lag made small parts
// of it poke through the cloth and flicker. Tuck those body vertices (the white
// underwear texels of the body texture, found offline) a little inward along their
// normals. They sit under the skirt, so the silhouette does not change.
export const UNDERWEAR_TUCK = 0.025; // avatar units (≈2.8 cm in the world)
export const BODY_VERTEX_COUNT = 7798;
export const UNDERWEAR_VERTICES = Object.freeze([
  1131, 1133, 1135, 1136, 1138, 1813, 1814, 1815, 1816, 1817, 1818, 1819, 1820, 1821, 1822, 1823, 1824, 1825,
  1826, 1827, 1828, 1829, 1830, 1831, 1832, 1833, 1834, 1835, 1836, 1837, 1838, 1839, 1840, 1841, 1842, 1844,
  1853, 1872, 1873, 1874, 1875, 1876, 1877, 1878, 1879, 1880, 1881, 1882, 1883, 1884, 1885, 1886, 1887, 1888,
  1889, 1890, 1891, 1892, 1893, 1894, 1895, 1897, 1898, 1901, 1902, 1903, 1904, 1906, 1907, 1908, 1909, 1911,
  1912, 1913, 1914, 1915, 1916, 1917, 1918, 1919, 1920, 1921, 1922, 1923, 1924, 1925, 1926, 1927, 1928, 1929,
  1930, 1931, 1932, 1933, 1934, 1935, 1936, 1937, 1938, 1940, 1941, 1942, 1944, 1953, 1956, 1973, 1974, 1975,
  1976, 1977, 1978, 1979, 1980, 1981, 1982, 1984, 1985, 1986, 1987, 1988, 1989, 1990, 1991, 1992, 1994, 2007,
  2008, 2009, 2011, 2013, 2014, 2082, 2083, 2084, 2086, 2088, 2089, 2090, 2093, 2095, 2096, 2098, 2100, 2101
]);
export function tuckUnderwear(positions, normals, amount = UNDERWEAR_TUCK) {
  if (positions.length !== BODY_VERTEX_COUNT * 3 || normals.length !== positions.length) return 0;
  for (const v of UNDERWEAR_VERTICES)
    for (let k = 0; k < 3; k++) positions[v * 3 + k] -= normals[v * 3 + k] * amount;
  return UNDERWEAR_VERTICES.length;
}

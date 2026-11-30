# Common-password list

`common-passwords.txt` is the list `security.ValidatePassword` refuses as `password is too common`: 20,000 passwords, lower case, sorted by bytes, one a line. [Security and audit](../../../../../docs/security-audit.md#passwords) says how the rule reads it.

## Source

- SecLists, `Passwords/Common-Credentials/Pwdb_top-1000000.txt` (<https://github.com/danielmiessler/SecLists>).
- The file has not changed since commit `12274c98fdebe98c7a7284914436a472ed469aed` (2025-03-22) and was read at commit `abe37a24be7dd50d676840c9f63dca87de5117f8` (2026-11-19).
- Git blob `99665aeb16c221dfb9a258e39dd58fa37116cfdd`, SHA-256 `e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8`, 1,000,000 lines.
- It is the first million passwords of Pwdb-Public (<https://github.com/ignis-sec/Pwdb-Public>), counted over about a billion published sign-in records, most common first.
- Both are under the MIT licence; their notices are in [LICENSE](LICENSE).

## How the list is made

In the source's order:

1. A line holding a character outside printable ASCII, or a space at either end, is skipped.
2. The rest is lower-cased and kept once.
3. One that reads as a mail address (an `@` with a `.` after it) is left out.
4. The first 10,000 of 8 to 11 characters and the first 10,000 of 12 to 128 are kept.
5. They are sorted by bytes and written one a line, each line ending in a newline.

8 is the shortest password the rule takes and 12 the chart's default (`auth.passwordMinLength`), so either minimum has at least 3,000 of the most common passwords it would otherwise take (ASVS 5.0 V6.2.4). `TestTheCommonPasswordListIsLowerCaseSortedAndLongEnough` holds the file to that shape.

To make it again from a copy of the source file:

```python
import re, sys
src, out = sys.argv[1], sys.argv[2]
mail = re.compile(r'@[^@]*\.')
seen, short, long_ = set(), [], []
for b in open(src, 'rb'):
    b = b.rstrip(b'\n').rstrip(b'\r')
    if not b or any(c < 0x20 or c > 0x7e for c in b):
        continue
    s = b.decode('ascii')
    if s != s.strip(' '):
        continue
    f = s.lower()
    if f in seen:
        continue
    seen.add(f)
    if mail.search(f):
        continue
    if 8 <= len(f) <= 11 and len(short) < 10000:
        short.append(f)
    elif 12 <= len(f) <= 128 and len(long_) < 10000:
        long_.append(f)
    if len(short) == 10000 and len(long_) == 10000:
        break
open(out, 'wb').write(''.join(e + '\n' for e in sorted(short + long_)).encode('ascii'))
```

The result's SHA-256 is `ef9db9dae40d63e510e21b2b7600fa461725cb2940c8fcfac80b9cf4f0a4e21b`.

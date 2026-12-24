#pragma once

#include <algorithm>

namespace readtrail {

// Entries must be in document order. Equal positions select the last entry.
template<class Entries, class Member>
int indexAtOrBefore(const Entries &entries, int position, Member member) {
    const auto end = std::ranges::upper_bound(entries, position, {}, member);
    return int(end - entries.begin()) - 1;
}

} // namespace readtrail

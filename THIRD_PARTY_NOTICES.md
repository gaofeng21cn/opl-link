# Third-party notices

OPL Link uses [MarkdownUI](https://github.com/gonzalezreal/swift-markdown-ui) 2.4.1 for native GitHub Flavored Markdown. Its dependencies include NetworkImage and cmark-gfm. Exact revisions are recorded in the Xcode SwiftPM lock file. The corresponding license texts are bundled in `Resources/ThirdPartyLicenses`.

Fish Pocket, DSH Go, and Agents Anywhere were used as product and interaction references. Their source code is not included in this implementation.

Internet transport follows [DSH Remote](https://github.com/liguobao/ds-harness-remote) v1 at `f214c5abb39434d0e8358956bfca8d4529981fee` (MIT), including its fixed Noise prologue and bounded plaintext fragmentation layout. The Swift binding uses [swift-noise](https://github.com/swift-libp2p/swift-noise) at `0adfd28786322784860fb3c8f228591c6e8fd92f` (MIT), [swift-crypto](https://github.com/apple/swift-crypto) 4.0.0 (Apache-2.0 with Runtime Library Exception), and its swift-asn1 dependency. Exact transitive revisions are in both SwiftPM lock files. Corresponding license texts are bundled in `Resources/ThirdPartyLicenses`. The Node interoperability test loads clatterjs 1.0.0 (MIT) from an explicitly configured temporary installation; it is not shipped in the iOS app.

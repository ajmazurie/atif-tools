prefix ?= $(HOME)/.local
bindir := $(prefix)/bin
libdir := $(prefix)/lib/atif-tools

.PHONY: build
build:
	pnpm run build

.PHONY: clean
clean:
	rm -rf dist
	rm -f *.tsbuildinfo

.PHONY: install
install: build
	@mkdir -p "$(libdir)" "$(bindir)"
	@rm -rf "$(libdir)/dist"
	@cp -R dist "$(libdir)/dist"
	@./scripts/install-shim.sh "$(bindir)/cursor-to-atif" "$(libdir)/dist/tools/cursor-to-atif/cursor-to-atif.js"
	@./scripts/install-shim.sh "$(bindir)/atif-to-canvas" "$(libdir)/dist/tools/atif-to-canvas/atif-to-canvas.js"
	@./scripts/install-shim.sh "$(bindir)/atif-to-md" "$(libdir)/dist/tools/atif-to-md/atif-to-md.js"
	@./scripts/install-shim.sh "$(bindir)/atif-to-html" "$(libdir)/dist/tools/atif-to-html/atif-to-html.js"

.PHONY: test
test:
	pnpm run test

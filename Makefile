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
	@mkdir -p $(libdir) $(bindir)
	@rm -rf $(libdir)/dist
	@cp -R dist $(libdir)/dist
	@node_bin="$$(node -p 'process.execPath')"; \
	printf '%s\n' '#!/bin/sh' "exec \"$$node_bin\" \"$(libdir)/dist/tools/cursor-to-atif/cursor-to-atif.js\" \"\$$@\"" > $(bindir)/cursor-to-atif; \
	printf '%s\n' '#!/bin/sh' "exec \"$$node_bin\" \"$(libdir)/dist/tools/atif-to-canvas/atif-to-canvas.js\" \"\$$@\"" > $(bindir)/atif-to-canvas
	@chmod +x $(bindir)/cursor-to-atif $(bindir)/atif-to-canvas

.PHONY: test
test:
	pnpm run test

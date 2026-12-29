#!/usr/bin/env bun
import { generateOpenApiJson } from "@wopal/ellamaka/wopal/dev-contracts"

process.stdout.write(await generateOpenApiJson())

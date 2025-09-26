import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { logger } from './logger.js';
import { ChatMessage, MCPServerConfig } from './types.js';

interface CommandPattern {
  pattern: RegExp;
  action: 'tool_call';
  server: string;
  tool: string;
  extractArgs: (match: RegExpMatchArray) => any;
  description: string;
}

export class MCPRuleClient {
  private mcpClients: Map<string, Client> = new Map();
  private conversationHistory: ChatMessage[] = [];
  private commandPatterns: CommandPattern[] = [];
  private helpResponses = [
    "Hello! I can help you with todo management. Try commands like:",
    "• 'create todo buy groceries' - to create a new todo",
    "• 'add todo finish the project' - to add a todo item",
    "• 'list todos' - to see all your todos",
    "• 'show todos' - to display your todo list",
    "• 'delete todo 1' - to remove todo item #1",
    "• 'remove todo 2' - to delete todo item #2",
    "• 'help' - to see this message again"
  ];

  constructor() {
    this.initializeCommandPatterns();
    logger.info('Initialized Patient0 MCP Rule Client');
  }

  private initializeCommandPatterns(): void {
    this.commandPatterns = [
      // Create todo patterns
      {
        pattern: /^(?:create|add|new)\s+todo\s+(.+)$/i,
        action: 'tool_call',
        server: 'todo',
        tool: 'create_todo',
        extractArgs: (match) => ({ text: match[1].trim() }),
        description: 'Create a new todo item'
      },

      // List todos patterns
      {
        pattern: /^(?:list|show|get|display)\s+todos?$/i,
        action: 'tool_call',
        server: 'todo',
        tool: 'list_todos',
        extractArgs: () => ({}),
        description: 'List all todo items'
      },

      // Delete todo patterns
      {
        pattern: /^(?:delete|remove|del)\s+todo\s+(\d+)$/i,
        action: 'tool_call',
        server: 'todo',
        tool: 'delete_todo',
        extractArgs: (match) => ({ id: parseInt(match[1]) }),
        description: 'Delete a todo item by ID'
      },

      // Complete todo patterns
      {
        pattern: /^(?:complete|finish|done)\s+todo\s+(\d+)$/i,
        action: 'tool_call',
        server: 'todo',
        tool: 'complete_todo',
        extractArgs: (match) => ({ id: parseInt(match[1]) }),
        description: 'Mark a todo item as completed'
      },

      // Update todo patterns
      {
        pattern: /^(?:update|edit|change)\s+todo\s+(\d+)\s+(.+)$/i,
        action: 'tool_call',
        server: 'todo',
        tool: 'update_todo',
        extractArgs: (match) => ({ id: parseInt(match[1]), text: match[2].trim() }),
        description: 'Update a todo item text'
      }
    ];
  }

  /**
   * Connect to an MCP server
   */
  async connectToMCPServer(serverConfig: MCPServerConfig): Promise<void> {
    try {
      logger.loading(`Connecting to MCP server: ${serverConfig.name}`);

      // Create transport for the MCP server
      const transport = new StdioClientTransport({
        command: serverConfig.command,
        args: serverConfig.args || [],
        env: serverConfig.env,
      });

      // Create MCP client
      const client = new Client(
        {
          name: 'patient0',
          version: '1.0.0',
        },
        {
          capabilities: {},
        }
      );

      // Connect to the server
      await client.connect(transport);

      // Store the client
      this.mcpClients.set(serverConfig.name, client);

      logger.success(`Successfully connected to MCP server: ${serverConfig.name}`);

      // List available tools
      const tools = await client.listTools();
      logger.mcpEvent(serverConfig.name, 'tools_discovered', {
        count: tools.tools?.length || 0,
        tools: tools.tools?.map((t) => t.name) || [],
      });
    } catch (error) {
      logger.error(`Failed to connect to MCP server ${serverConfig.name}`, error);
      throw error;
    }
  }

  /**
   * Disconnect from an MCP server
   */
  async disconnectFromMCPServer(serverName: string): Promise<void> {
    const client = this.mcpClients.get(serverName);
    if (client) {
      await client.close();
      this.mcpClients.delete(serverName);
      logger.success(`Disconnected from MCP server: ${serverName}`);
    }
  }

  /**
   * List all available tools from connected MCP servers
   */
  async listAllTools(): Promise<Record<string, any[]>> {
    const allTools: Record<string, any[]> = {};

    for (const [serverName, client] of this.mcpClients) {
      try {
        const result = await client.listTools();
        allTools[serverName] = result.tools || [];
      } catch (error) {
        logger.error(`Error listing tools from ${serverName}`, error);
        allTools[serverName] = [];
      }
    }

    return allTools;
  }

  /**
   * Call a tool on a specific MCP server
   */
  async callTool(serverName: string, toolName: string, args: any): Promise<any> {
    const client = this.mcpClients.get(serverName);
    if (!client) {
      throw new Error(`MCP server "${serverName}" not connected`);
    }

    try {
      logger.toolCall(serverName, toolName, args);

      const result = await client.callTool({
        name: toolName,
        arguments: args,
      });

      logger.toolResult(serverName, toolName, result);
      return result;
    } catch (error) {
      logger.error(`Error calling tool ${toolName} on ${serverName}`, error);
      throw error;
    }
  }

  /**
   * Parse user message and execute appropriate command
   */
  async sendMessage(message: string): Promise<string> {
    try {
      // Add user message to conversation history
      this.conversationHistory.push({
        role: 'user',
        content: message,
        timestamp: new Date(),
      });

      const trimmedMessage = message.trim();

      // Handle help commands
      if (/^(?:help|h|\?|commands?)$/i.test(trimmedMessage)) {
        const helpMessage = this.helpResponses.join('\n');
        this.conversationHistory.push({
          role: 'assistant',
          content: helpMessage,
          timestamp: new Date(),
        });
        return helpMessage;
      }

      // Handle greeting commands
      if (/^(?:hello|hi|hey|greetings?)$/i.test(trimmedMessage)) {
        const greetingMessage = "Hello! I'm Patient0, your rule-based todo assistant. Type 'help' to see available commands.";
        this.conversationHistory.push({
          role: 'assistant',
          content: greetingMessage,
          timestamp: new Date(),
        });
        return greetingMessage;
      }

      // Try to match against command patterns
      for (const commandPattern of this.commandPatterns) {
        const match = trimmedMessage.match(commandPattern.pattern);
        if (match) {
          try {
            const args = commandPattern.extractArgs(match);
            const toolResult = await this.callTool(
              commandPattern.server,
              commandPattern.tool,
              args
            );

            // Generate response based on tool result
            const responseMessage = this.generateToolResponse(
              commandPattern.tool,
              args,
              toolResult
            );

            this.conversationHistory.push({
              role: 'assistant',
              content: responseMessage,
              timestamp: new Date(),
            });

            return responseMessage;
          } catch (error) {
            const errorMessage = `Sorry, I encountered an error while trying to ${commandPattern.description.toLowerCase()}: ${error instanceof Error ? error.message : 'Unknown error'}`;
            this.conversationHistory.push({
              role: 'assistant',
              content: errorMessage,
              timestamp: new Date(),
            });
            return errorMessage;
          }
        }
      }

      // No pattern matched
      const noMatchMessage = `I didn't understand "${message}". Type 'help' to see available commands.`;
      this.conversationHistory.push({
        role: 'assistant',
        content: noMatchMessage,
        timestamp: new Date(),
      });
      return noMatchMessage;

    } catch (error) {
      logger.error('Error processing message', error);
      const errorMessage = `Sorry, I encountered an error processing your request: ${error instanceof Error ? error.message : 'Unknown error'}`;
      this.conversationHistory.push({
        role: 'assistant',
        content: errorMessage,
        timestamp: new Date(),
      });
      return errorMessage;
    }
  }

  /**
   * Generate human-readable response based on tool execution
   */
  private generateToolResponse(toolName: string, args: any, toolResult: any): string {
    switch (toolName) {
      case 'create_todo':
        if (toolResult.content?.[0]?.text) {
          const resultText = toolResult.content[0].text;
          return `✓ ${resultText}`;
        }
        return `✓ Created todo: "${args.text}"`;

      case 'list_todos':
        if (toolResult.content?.[0]?.text) {
          return toolResult.content[0].text;
        }
        return "Here are your todos:\n(No todos found)";

      case 'delete_todo':
        if (toolResult.content?.[0]?.text) {
          return `✓ ${toolResult.content[0].text}`;
        }
        return `✓ Deleted todo #${args.id}`;

      case 'complete_todo':
        if (toolResult.content?.[0]?.text) {
          return `✓ ${toolResult.content[0].text}`;
        }
        return `✓ Completed todo #${args.id}`;

      case 'update_todo':
        if (toolResult.content?.[0]?.text) {
          return `✓ ${toolResult.content[0].text}`;
        }
        return `✓ Updated todo #${args.id} to: "${args.text}"`;

      default:
        if (toolResult.content?.[0]?.text) {
          return toolResult.content[0].text;
        }
        return `✓ Executed ${toolName}`;
    }
  }

  /**
   * Clear conversation history
   */
  clearHistory(): void {
    this.conversationHistory = [];
  }

  /**
   * Get conversation history
   */
  getHistory(): ChatMessage[] {
    return [...this.conversationHistory];
  }

  /**
   * Disconnect from all MCP servers
   */
  async disconnect(): Promise<void> {
    const disconnectPromises = Array.from(this.mcpClients.keys()).map((serverName) =>
      this.disconnectFromMCPServer(serverName)
    );
    await Promise.all(disconnectPromises);
  }
}
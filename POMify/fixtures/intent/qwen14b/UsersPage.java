package pages;

import java.util.List;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

public class UsersPage {

  private final WebDriver driver;
  private final By usersLinkLocator = By.linkText("Users");
  private final By newUserLinkLocator = By.xpath(
    "/html/body/div[3]/div/div[2]/a"
  );
  private final By newUsernameLocator = By.id("jsnew_username");
  private final By newPasswordLocator = By.id("jsnew_password");
  private final By confirmPasswordLocator = By.id("jsconfirm_password");
  private final By emailLocator = By.id("jsemail");
  private final By roleDropdownLocator = By.id("jsrole");
  private final By saveButtonLocator = By.xpath(
    "//*[@id=\"jsform\"]/div[1]/div/button"
  );
  private final By userRowLocator = By.xpath(
    "/html/body/div[3]/div/div[2]/table/tbody/tr"
  );
  private final By usernameColumnLocator = By.xpath("./td[1]/a");

  public UsersPage(WebDriver driver) {
    this.driver = driver;
  }

  public void navigateToUsersPage() {
    driver.findElement(usersLinkLocator).click();
  }

  public void addUser(String username, String password, String email) {
    driver.findElement(newUserLinkLocator).click();
    driver.findElement(newUsernameLocator).sendKeys(username);
    driver.findElement(newPasswordLocator).sendKeys(password);
    driver.findElement(confirmPasswordLocator).sendKeys(password);
    driver.findElement(emailLocator).sendKeys(email);
    new Select(driver.findElement(roleDropdownLocator)).selectByVisibleText(
      "Administrator"
    );
    driver.findElement(saveButtonLocator).click();
  }

  public int getRowCount() {
    List<WebElement> rows = driver.findElements(userRowLocator);
    return rows.size();
  }

  public UserRow getRow(int index) {
    List<WebElement> rows = driver.findElements(userRowLocator);
    WebElement row = rows.get(index);
    String username = row.findElement(usernameColumnLocator).getText();
    return new UserRow(username);
  }

  public static class UserRow {

    private final String username;

    public UserRow(String username) {
      this.username = username;
    }

    public String getUsername() {
      return username;
    }
  }
}
